import fs from "node:fs";
import fsp from "node:fs/promises";
import zlib from "node:zlib";
import readline from "node:readline";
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
 */
export async function streamLines(
  filePath: string,
  onLine: (line: string, lineNumber: number) => boolean | void
): Promise<GzipProbeResult & { stoppedEarly: boolean }> {
  const probe = await probeGzipFile(filePath);
  const fileStream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  const gunzip = probe.isGzipped ? zlib.createGunzip() : null;
  const inputStream: NodeJS.ReadableStream = gunzip ? fileStream.pipe(gunzip) : fileStream;

  const rl = readline.createInterface({
    input: inputStream,
    crlfDelay: Infinity,
  });

  let lineNumber = 0;
  let stoppedEarly = false;
  let streamErr: Error | null = null;

  fileStream.on("error", (err) => {
    if (!stoppedEarly) {
      streamErr = err;
      if (gunzip) gunzip.destroy(err);
      rl.close();
    }
  });
  if (gunzip) {
    gunzip.on("error", (err) => {
      if (!stoppedEarly) {
        streamErr = err;
        rl.close();
      }
    });
  }

  try {
    for await (const line of rl) {
      lineNumber += 1;
      const keepGoing = onLine(line, lineNumber);
      if (keepGoing === false) {
        stoppedEarly = true;
        break;
      }
    }
  } catch (err) {
    if (!stoppedEarly) throw err;
  } finally {
    rl.close();
    if (gunzip) {
      fileStream.unpipe(gunzip);
      gunzip.destroy();
    }
    fileStream.destroy();
  }

  if (!stoppedEarly && streamErr) {
    throw streamErr;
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
