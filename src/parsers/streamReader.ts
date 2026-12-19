import fs from "node:fs";
import fsp from "node:fs/promises";
import zlib from "node:zlib";
import { StringDecoder } from "node:string_decoder";
import { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import type { BioFormat } from "./types.js";

const FORMAT_MAP: Array<[RegExp, BioFormat]> = [
  [/\.(fasta|fa|fna|ffn|faa|frn)(\.gz|\.bgz)?$/i, "fasta"],
  [/\.(fastq|fq)(\.gz|\.bgz)?$/i, "fastq"],
  [/\.vcf(\.gz|\.bgz)?$/i, "vcf"],
  [/\.(bed|bedgraph|narrowpeak|broadpeak)(\.gz|\.bgz)?$/i, "bed"],
  [/\.(gff|gff3|gtf)(\.gz|\.bgz)?$/i, "gff"],
  [/\.sam(\.gz|\.bgz)?$/i, "sam"],
];

/** Standard 28-byte empty BGZF EOF block written by bgzip / htslib. */
const BGZF_EOF_MARKER = Buffer.from([
  0x1f, 0x8b, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0x06, 0x00, 0x42, 0x43,
  0x02, 0x00, 0x1b, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

export function detectBioFormat(filePath: string): BioFormat | null {
  const base = path.basename(filePath);
  for (const [re, fmt] of FORMAT_MAP) {
    if (re.test(base)) return fmt;
  }
  return null;
}

export interface GzipProbeResult {
  isGzipped: boolean;
  isBgzf: boolean;
  bgzfHasEofMarker: boolean;
  fileSizeBytes: number;
}

/**
 * Non-blocking async probe for gzip magic bytes (0x1f 0x8b), BGZF extra subfield ("BC"),
 * and trailing 28-byte BGZF EOF marker (detects truncated htslib/bgzip archives).
 */
export async function probeGzipFile(filePath: string): Promise<GzipProbeResult> {
  const stat = await fsp.stat(filePath);
  const fh = await fsp.open(filePath, "r");
  try {
    const header = Buffer.alloc(18);
    const { bytesRead } = await fh.read(header, 0, Math.min(18, stat.size), 0);
    const isGzipped = bytesRead >= 2 && header[0] === 0x1f && header[1] === 0x8b;
    // RFC 1952 FEXTRA flag (0x04) + BGZF subfield ID "BC" (0x42, 0x43) at bytes 12-13
    const isBgzf =
      isGzipped &&
      bytesRead >= 16 &&
      (header[3] & 0x04) !== 0 &&
      header[12] === 0x42 &&
      header[13] === 0x43;

    let bgzfHasEofMarker = true;
    if (isBgzf) {
      if (stat.size < 28) {
        bgzfHasEofMarker = false;
      } else {
        const tail = Buffer.alloc(28);
        await fh.read(tail, 0, 28, stat.size - 28);
        bgzfHasEofMarker = tail.equals(BGZF_EOF_MARKER);
      }
    }

    return { isGzipped, isBgzf, bgzfHasEofMarker, fileSizeBytes: stat.size };
  } finally {
    await fh.close();
  }
}

/**
 * Streams lines from plain text, gzip, or multi-member BGZF files in O(1) memory.
 * Propagates real corrupt-gzip / I/O errors instead of swallowing them, while cleanly
 * tearing down streams on intentional early exit (e.g., 200-record preview of a 50 GB file).
 * Splits lines itself instead of readline: readline throws an uncatchable RangeError past V8's
 * ~512 MiB string limit (misnamed binary, unwrapped giant chromosome) and the parse never settles.
 */
export const MAX_LINE_CHARS = 256 * 1024 * 1024;

export async function streamLines(
  filePath: string,
  onLine: (line: string, lineNumber: number) => boolean | void
): Promise<GzipProbeResult & { stoppedEarly: boolean }> {
  const probe = await probeGzipFile(filePath);
  const inflate = probe.isGzipped ? zlib.createGunzip() : new PassThrough();
  const decoder = new StringDecoder("utf8");
  let lineNumber = 0;
  let stoppedEarly = false;
  let parts: string[] = [];
  let partsLen = 0;

  // CRLF and classic-Mac CR-only endings, as readline handled them. Returns false once the consumer stops.
  const emit = (raw: string): boolean => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    for (const piece of line.includes("\r") ? line.split("\r") : [line]) {
      lineNumber += 1;
      if (onLine(piece, lineNumber) === false) return false;
    }
    return true;
  };

  // Returns false once the consumer asked to stop.
  const feed = (s: string): boolean => {
    let start = 0;
    let nl: number;
    while ((nl = s.indexOf("\n", start)) !== -1) {
      let line = s.slice(start, nl);
      if (parts.length) {
        line = parts.join("") + line;
        parts = [];
        partsLen = 0;
      }
      start = nl + 1;
      if (!emit(line)) return false;
    }
    if (start < s.length) {
      parts.push(s.slice(start));
      partsLen += s.length - start;
      if (partsLen > MAX_LINE_CHARS) {
        throw new Error("Line longer than 256 MiB: not a line-based text genomics file.");
      }
    }
    return true;
  };

  // Errors from the consumer are kept aside: on Node 22 pipeline() reports them as a generic AbortError.
  let consumerErr: unknown = null;
  try {
    await pipeline(
      fs.createReadStream(filePath, { highWaterMark: 64 * 1024 }),
      inflate,
      async (source: AsyncIterable<Buffer>) => {
        try {
          for await (const chunk of source) {
            if (!feed(decoder.write(chunk))) {
              stoppedEarly = true;
              return;
            }
          }
          if (feed(decoder.end()) && parts.length) emit(parts.join(""));
        } catch (err) {
          consumerErr = err;
          throw err;
        }
      }
    );
  } catch (err) {
    if (consumerErr) throw consumerErr;
    if (!stoppedEarly) throw err;
  }

  return { ...probe, stoppedEarly };
}

/**
 * Streams a FASTA or FASTQ file to extract the FULL sequence for a selected record ID
 * (up to maxBases safety limit so multi-hundred-MB chromosomes never OOM the editor).
 */
export async function extractFullSequenceById(
  filePath: string,
  format: "fasta" | "fastq",
  targetId: string,
  maxBases = 2_000_000
): Promise<{ id: string; sequence: string; truncated: boolean; fullLength: number } | null> {
  if (format === "fasta") {
    let found = false;
    let collecting = false;
    let seq = "";
    let fullLength = 0;
    let truncated = false;
    let recIdx = 0;

    await streamLines(filePath, (raw) => {
      const line = raw.trim();
      if (!line || line.startsWith(";")) return;
      if (line.startsWith(">")) {
        if (collecting) return false;
        recIdx += 1;
        const body = line.slice(1).trim();
        const spaceIdx = body.search(/\s/);
        const id = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)) || `record_${recIdx}`;
        if (id === targetId) {
          found = true;
          collecting = true;
        }
        return;
      }
      if (collecting) {
        const cleaned = line.replace(/\s+/g, "");
        fullLength += cleaned.length;
        if (seq.length < maxBases) {
          seq += cleaned.slice(0, maxBases - seq.length);
          if (fullLength > maxBases) truncated = true;
        } else {
          truncated = true;
        }
      }
    });

    return found ? { id: targetId, sequence: seq, truncated, fullLength } : null;
  }

  // FASTQ
  let mod = 0;
  let curId = "";
  let matched: { id: string; sequence: string; truncated: boolean; fullLength: number } | null = null;

  await streamLines(filePath, (raw) => {
    const line = raw.replace(/\r$/, "");
    if (mod === 0) {
      if (!line) return;
      const body = (line.startsWith("@") ? line.slice(1) : line).trim();
      curId = body.split(/\s/)[0];
      mod = 1;
    } else if (mod === 1) {
      if (curId === targetId) {
        const cleaned = line.trim();
        const truncated = cleaned.length > maxBases;
        matched = {
          id: targetId,
          sequence: truncated ? cleaned.slice(0, maxBases) : cleaned,
          truncated,
          fullLength: cleaned.length,
        };
        return false;
      }
      mod = 2;
    } else if (mod === 2) {
      mod = 3;
    } else {
      mod = 0;
    }
  });

  return matched;
}
