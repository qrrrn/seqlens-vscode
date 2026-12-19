import path from "node:path";
import { detectBioFormat, streamLines } from "./streamReader.js";
import type { BioFormat, ChartBar, ColumnDef, ParsedFileReport, ParseOptions, TableRow } from "./types.js";

/** Complete IUPAC DNA/RNA complement map (case-preserving). */
const COMPLEMENT_MAP: Record<string, string> = {
  A: "T", T: "A", U: "A", C: "G", G: "C",
  R: "Y", Y: "R", S: "S", W: "W", K: "M", M: "K",
  B: "V", V: "B", D: "H", H: "D", N: "N",
  a: "t", t: "a", u: "a", c: "g", g: "c",
  r: "y", y: "r", s: "s", w: "w", k: "m", m: "k",
  b: "v", v: "b", d: "h", h: "d", n: "n",
};

const IUPAC_AMBIG_RE = /[RYSWKMBDHV]/g;
// Per-character class table: a Set lookup + toUpperCase per base made chromosome-scale FASTA ~2.5x slower.
const [GC, AT, AMBIG, PROTEIN, SKIP, GAP] = [1, 2, 3, 4, 5, 6];
const RESIDUE_CLASS = new Uint8Array(128);
for (const [chars, cls] of [["GC", GC], ["ATU", AT], ["RYSWKMBDHVN", AMBIG], ["EFIJLOPQXZ*", PROTEIN]] as const) {
  for (const c of chars) RESIDUE_CLASS[c.charCodeAt(0)] = RESIDUE_CLASS[c.toLowerCase().charCodeAt(0)] = cls;
}
RESIDUE_CLASS[32] = RESIDUE_CLASS[9] = SKIP;
RESIDUE_CLASS[45] = GAP;
const SINGLE_BASE_DNA = new Set(["A", "C", "G", "T"]);

const CODON_TABLE: Record<string, string> = {
  TTT: "F", TTC: "F", TTA: "L", TTG: "L", CTT: "L", CTC: "L", CTA: "L", CTG: "L",
  ATT: "I", ATC: "I", ATA: "I", ATG: "M", GTT: "V", GTC: "V", GTA: "V", GTG: "V",
  TCT: "S", TCC: "S", TCA: "S", TCG: "S", CCT: "P", CCC: "P", CCA: "P", CCG: "P",
  ACT: "T", ACC: "T", ACA: "T", ACG: "T", GCT: "A", GCC: "A", GCA: "A", GCG: "A",
  TAT: "Y", TAC: "Y", TAA: "*", TAG: "*", CAT: "H", CAC: "H", CAA: "Q", CAG: "Q",
  AAT: "N", AAC: "N", AAA: "K", AAG: "K", GAT: "D", GAC: "D", GAA: "E", GAG: "E",
  TGT: "C", TGC: "C", TGA: "*", TGG: "W", CGT: "R", CGC: "R", CGA: "R", CGG: "R",
  AGT: "S", AGC: "S", AGA: "R", AGG: "R", GGT: "G", GGC: "G", GGA: "G", GGG: "G",
};

/** Full IUPAC reverse complement (ignores whitespace/gaps if stripped beforehand). */
export function reverseComplement(seq: string): string {
  const clean = seq.replace(/[\s-]+/g, "");
  let out = "";
  for (let i = clean.length - 1; i >= 0; i -= 1) {
    const ch = clean[i];
    out += COMPLEMENT_MAP[ch] ?? ch;
  }
  return out;
}

/**
 * Translates DNA/RNA in the given reading frame (0, 1, or 2).
 * Preserves reading frame across IUPAC ambiguity codes (R,Y,S,W,K,M,B,D,H,V -> N -> X)
 * instead of deleting them and causing downstream frameshifts.
 */
export function translateDna(seq: string, frame = 0): string {
  const clean = seq
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/U/g, "T")
    .replace(IUPAC_AMBIG_RE, "N")
    .replace(/[^ACGTN]/g, "N");
  let aa = "";
  for (let i = frame; i + 2 < clean.length; i += 3) {
    const codon = clean.slice(i, i + 3);
    aa += CODON_TABLE[codon] ?? "X";
  }
  return aa;
}

export function translateSixFrames(seq: string): Array<{ label: string; sequence: string }> {
  const rc = reverseComplement(seq);
  return [
    { label: "+1", sequence: translateDna(seq, 0) },
    { label: "+2", sequence: translateDna(seq, 1) },
    { label: "+3", sequence: translateDna(seq, 2) },
    { label: "-1", sequence: translateDna(rc, 0) },
    { label: "-2", sequence: translateDna(rc, 1) },
    { label: "-3", sequence: translateDna(rc, 2) },
  ];
}

function fmtInt(n: number): string {
  return n.toLocaleString("en-US");
}

function computeLengthStats(lengths: number[]): { n50: number; l50: number; median: number; min: number; max: number } {
  if (lengths.length === 0) return { n50: 0, l50: 0, median: 0, min: 0, max: 0 };
  const sorted = [...lengths].sort((a, b) => b - a);
  const total = sorted.reduce((acc, v) => acc + v, 0);
  const half = total / 2;
  let running = 0;
  let n50 = sorted[0];
  let l50 = 1;
  for (let i = 0; i < sorted.length; i += 1) {
    running += sorted[i];
    if (running >= half) {
      n50 = sorted[i];
      l50 = i + 1;
      break;
    }
  }
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  return { n50, l50, median, min: sorted[sorted.length - 1], max: sorted[0] };
}

function topCounts(map: Map<string, number>, maxBars = 12): ChartBar[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxBars)
    .map(([label, value]) => ({ label, value }));
}

function lengthHistogram(lengths: number[], bins = 10): ChartBar[] {
  if (lengths.length === 0) return [];
  let min = lengths[0];
  let max = lengths[0];
  for (const v of lengths) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min === max) return [{ label: `${min} bp`, value: lengths.length }];
  const step = Math.max(1, Math.ceil((max - min + 1) / bins));
  const counts = new Array<number>(bins).fill(0);
  for (const v of lengths) {
    const idx = Math.min(bins - 1, Math.floor((v - min) / step));
    counts[idx] += 1;
  }
  return counts
    .map((value, idx) => ({
      label: `${min + idx * step}-${min + (idx + 1) * step - 1}`,
      value,
    }))
    .filter((b) => b.value > 0);
}

function addBgzfWarning(warnings: string[], meta: { isBgzf: boolean; bgzfHasEofMarker: boolean; stoppedEarly: boolean }) {
  if (meta.isBgzf && !meta.bgzfHasEofMarker) {
    warnings.push("BGZF archive is missing the standard 28-byte EOF marker (file may be truncated or still writing).");
  }
}

async function parseFasta(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const warnings: string[] = [];
  const rows: TableRow[] = [];
  const lengths: number[] = [];
  let totalResidues = 0;
  let totalAcgtu = 0;
  let gcBases = 0;
  let ambigBases = 0;
  let proteinOnlyCount = 0;
  let gapChars = 0;
  let count = 0;
  let truncatedQc = false;

  let hasCurrent = false;
  let curId = "";
  let curDesc = "";
  let curLen = 0;
  let curAcgtu = 0;
  let curGc = 0;
  let curAmbig = 0;
  let curPreview = "";

  const flush = () => {
    if (!hasCurrent) return;
    count += 1;
    lengths.push(curLen);
    totalResidues += curLen;
    totalAcgtu += curAcgtu;
    gcBases += curGc;
    ambigBases += curAmbig;
    if (rows.length < opts.rowLimit) {
      const gcPct = curAcgtu > 0 ? Number(((curGc / curAcgtu) * 100).toFixed(1)) : 0;
      rows.push({
        id: curId,
        length: curLen,
        gcPct,
        nCount: curAmbig,
        description: curDesc,
        preview: curPreview,
      });
    }
    hasCurrent = false;
  };

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.trim();
    if (!line || line.startsWith(";")) return;
    if (line.startsWith(">")) {
      flush();
      if (count >= opts.qcLimit) {
        truncatedQc = true;
        return false;
      }
      const body = line.slice(1).trim();
      const spaceIdx = body.search(/\s/);
      curId = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)) || `record_${count + 1}`;
      curDesc = spaceIdx === -1 ? "" : body.slice(spaceIdx + 1).trim();
      curLen = 0;
      curAcgtu = 0;
      curGc = 0;
      curAmbig = 0;
      curPreview = "";
      hasCurrent = true;
      return;
    }
    if (!hasCurrent) return;
    for (let i = 0; i < line.length; i += 1) {
      const code = line.charCodeAt(i);
      const cls = code < 128 ? RESIDUE_CLASS[code] : 0;
      if (cls === SKIP) continue;
      if (cls === GAP) {
        gapChars += 1;
        continue;
      }
      curLen += 1;
      if (curPreview.length < 80) curPreview += line[i];
      if (cls === GC) {
        curGc += 1;
        curAcgtu += 1;
      } else if (cls === AT) {
        curAcgtu += 1;
      } else if (cls === AMBIG) {
        curAmbig += 1;
      } else if (cls === PROTEIN) {
        proteinOnlyCount += 1;
      }
    }
  });
  if (!truncatedQc) flush();
  addBgzfWarning(warnings, meta);

  const extLower = path.basename(filePath).toLowerCase();
  const isProtein =
    /\.faa(\.gz|\.bgz)?$/.test(extLower) ||
    (totalResidues > 0 && proteinOnlyCount / totalResidues > 0.02);

  const stats = computeLengthStats(lengths);
  const gcPct = totalAcgtu > 0 ? ((gcBases / totalAcgtu) * 100).toFixed(2) : "0.00";
  if (gapChars > 0) {
    warnings.push(`Alignment gap characters ('-': ${fmtInt(gapChars)}) were excluded from ungapped sequence lengths and GC%.`);
  }

  const columns: ColumnDef[] = isProtein
    ? [
        { key: "id", label: "Sequence ID", mono: true },
        { key: "length", label: "Length (aa)", numeric: true, mono: true },
        { key: "description", label: "Description" },
        { key: "preview", label: "Sequence Preview (first 80)", mono: true },
      ]
    : [
        { key: "id", label: "Sequence ID", mono: true },
        { key: "length", label: "Length", numeric: true, mono: true },
        { key: "gcPct", label: "GC %", numeric: true, mono: true },
        { key: "nCount", label: "N / Ambig", numeric: true, mono: true },
        { key: "description", label: "Description" },
        { key: "preview", label: "Sequence Preview (first 80)", mono: true },
      ];

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "fasta",
    isGzipped: meta.isGzipped,
    isBgzf: meta.isBgzf,
    isProtein,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: count,
    truncatedRows: count > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: { Molecule: isProtein ? "Protein (Amino Acid)" : "Nucleotide (DNA/RNA)" },
    metrics: [
      { label: "Sequences", value: fmtInt(count), sub: truncatedQc ? `capped at ${fmtInt(opts.qcLimit)}` : "full file" },
      { label: "Total Length", value: `${fmtInt(totalResidues)} ${isProtein ? "aa" : "bp"}` },
      { label: "N50 / L50", value: fmtInt(stats.n50), sub: `L50 = ${fmtInt(stats.l50)}` },
      { label: "Min / Med / Max", value: `${fmtInt(stats.min)} / ${fmtInt(stats.median)} / ${fmtInt(stats.max)}` },
      {
        label: isProtein ? "Type" : "GC Content",
        value: isProtein ? "Protein" : `${gcPct}%`,
        sub: isProtein ? undefined : `Ambig/N: ${fmtInt(ambigBases)}`,
      },
    ],
    columns,
    rows,
    primaryChart: {
      title: "Sequence Length Distribution",
      subtitle: `${fmtInt(count)} scanned sequences`,
      kind: "bar",
      points: lengthHistogram(lengths, 10),
    },
    warnings,
  };
}

/**
 * Streaming FASTQ parser with:
 * - Auto-detection of Phred+33 vs legacy Phred+64 / Solexa encoding
 * - Exact per-base quality up to 500 bp AND relative-position (0-100%) binning for long reads (PacBio HiFi / ONT)
 * - Strict record validation (missing @/+, seq/qual length mismatch, truncated trailing record)
 */
async function parseFastq(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const warnings: string[] = [];
  const rows: TableRow[] = [];
  const lengths: number[] = [];

  // Two-pass-free Phred auto-detection: keep ASCII histogram [0..127] plus raw sums!
  // For exact per-base & read metrics, collect raw ASCII sums for the first batch (up to 500 reads)
  // to infer offset (33 vs 64), or immediately adjust all totals once offset is known!
  interface BufferedRead {
    id: string;
    len: number;
    seqPreview: string;
    gc: number;
    qual: string;
  }

  const DETECT_WINDOW = 200;
  const buffered: BufferedRead[] = [];
  let minAscii = 127;
  let maxAscii = 0;
  let phredOffset: number | null = null;

  // Dynamic per-base arrays (up to 500 bp exact) + 50 relative-% bins for long reads (>500 bp)
  const EXACT_BP_CAP = 500;
  const perBaseSum = new Float64Array(EXACT_BP_CAP);
  const perBaseCnt = new Uint32Array(EXACT_BP_CAP);
  const REL_BINS = 50;
  const relBinSum = new Float64Array(REL_BINS);
  const relBinCnt = new Uint32Array(REL_BINS);
  let maxObservedReadLen = 0;

  let totalReads = 0;
  let totalSeqBases = 0;
  let totalQualBases = 0;
  let gcBases = 0;
  let q20Bases = 0;
  let q30Bases = 0;
  let qualSum = 0;
  let mismatchRecords = 0;
  let malformedHeaders = 0;
  let truncatedQc = false;

  const finalizeOffset = () => {
    if (phredOffset !== null) return;
    if (maxAscii === 0) {
      phredOffset = 33;
    } else if (
      minAscii >= 59 &&
      maxAscii > 74 &&
      // PacBio HiFi is Phred+33 with Q up to 93 (ASCII 126) and often no base below Q26, which
      // used to be misread as Phred+64. Legacy Phred+64 never exceeds ASCII 104 or short reads.
      maxAscii <= 104 &&
      buffered.every((r) => r.len <= 300)
    ) {
      phredOffset = 64;
      if (minAscii < 64) {
        warnings.push("Detected legacy Solexa / Phred+64 quality encoding (ASCII 59–104); adjusted offset to 64.");
      } else {
        warnings.push("Detected legacy Illumina Phred+64 quality encoding (ASCII 64–104); adjusted offset to 64.");
      }
    } else {
      phredOffset = 33;
    }
  };

  const ingestRead = (r: BufferedRead, offset: number) => {
    totalReads += 1;
    lengths.push(r.len);
    if (r.len > maxObservedReadLen) maxObservedReadLen = r.len;
    totalSeqBases += r.len;
    gcBases += r.gc;

    const qLen = Math.min(r.len, r.qual.length);
    if (r.qual.length !== r.len) mismatchRecords += 1;
    totalQualBases += qLen;

    let readQSum = 0;
    let readQ30 = 0;
    for (let i = 0; i < qLen; i += 1) {
      const q = Math.max(0, r.qual.charCodeAt(i) - offset);
      readQSum += q;
      if (q >= 20) q20Bases += 1;
      if (q >= 30) {
        q30Bases += 1;
        readQ30 += 1;
      }
      if (i < EXACT_BP_CAP) {
        perBaseSum[i] += q;
        perBaseCnt[i] += 1;
      }
      const bin = Math.min(REL_BINS - 1, Math.floor((i / Math.max(1, qLen)) * REL_BINS));
      relBinSum[bin] += q;
      relBinCnt[bin] += 1;
    }
    qualSum += readQSum;

    if (rows.length < opts.rowLimit) {
      rows.push({
        id: r.id,
        length: r.len,
        meanQ: qLen > 0 ? Number((readQSum / qLen).toFixed(1)) : 0,
        q30Pct: qLen > 0 ? Number(((readQ30 / qLen) * 100).toFixed(1)) : 0,
        gcPct: r.len > 0 ? Number(((r.gc / r.len) * 100).toFixed(1)) : 0,
        sequence: r.seqPreview,
      });
    }
  };

  let mod = 0;
  let curHeader = "";
  let curSeq = "";

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.replace(/\r$/, "");
    if (mod === 0) {
      if (!line) return;
      if (!line.startsWith("@")) malformedHeaders += 1;
      curHeader = (line.startsWith("@") ? line.slice(1) : line).trim();
      mod = 1;
    } else if (mod === 1) {
      curSeq = line;
      mod = 2;
    } else if (mod === 2) {
      if (!line.startsWith("+")) malformedHeaders += 1;
      mod = 3;
    } else {
      const qual = line;
      mod = 0;

      let readGc = 0;
      for (let i = 0; i < curSeq.length; i += 1) {
        const c = curSeq.charCodeAt(i) | 32;
        if (c === 103 || c === 99) readGc += 1;
      }
      const rec: BufferedRead = {
        id: curHeader.split(/\s/)[0] || `read_${totalReads + buffered.length + 1}`,
        len: curSeq.length,
        seqPreview: curSeq.slice(0, 80),
        gc: readGc,
        qual,
      };

      if (phredOffset === null) {
        for (let i = 0; i < qual.length; i += 1) {
          const code = qual.charCodeAt(i);
          if (code < minAscii) minAscii = code;
          if (code > maxAscii) maxAscii = code;
        }
        buffered.push(rec);
        if (buffered.length >= DETECT_WINDOW || buffered.length >= opts.qcLimit) {
          finalizeOffset();
          for (const b of buffered) ingestRead(b, phredOffset!);
          buffered.length = 0;
        }
      } else {
        ingestRead(rec, phredOffset);
      }

      if (totalReads + buffered.length >= opts.qcLimit) {
        truncatedQc = true;
        return false;
      }
    }
  });

  if (buffered.length > 0) {
    finalizeOffset();
    for (const b of buffered) ingestRead(b, phredOffset!);
    buffered.length = 0;
  }
  if (!truncatedQc && mod !== 0) {
    warnings.push("File ended mid-FASTQ record (incomplete 4-line block at EOF).");
  }
  if (mismatchRecords > 0) {
    warnings.push(`${fmtInt(mismatchRecords)} read(s) had mismatched sequence vs quality string lengths.`);
  }
  if (malformedHeaders > 0) {
    warnings.push(`${fmtInt(malformedHeaders)} malformed FASTQ header/separator line(s) encountered.`);
  }
  addBgzfWarning(warnings, meta);

  const stats = computeLengthStats(lengths);
  const meanQ = totalQualBases > 0 ? (qualSum / totalQualBases).toFixed(1) : "0.0";
  const q20Pct = totalQualBases > 0 ? ((q20Bases / totalQualBases) * 100).toFixed(1) : "0.0";
  const q30Pct = totalQualBases > 0 ? ((q30Bases / totalQualBases) * 100).toFixed(1) : "0.0";
  const gcPct = totalSeqBases > 0 ? ((gcBases / totalSeqBases) * 100).toFixed(1) : "0.0";

  const useRelativeBins = maxObservedReadLen > EXACT_BP_CAP;
  const perBasePoints: ChartBar[] = [];
  if (useRelativeBins) {
    for (let b = 0; b < REL_BINS; b += 1) {
      if (relBinCnt[b] > 0) {
        perBasePoints.push({
          label: `${Math.round(((b + 0.5) / REL_BINS) * 100)}%`,
          value: Number((relBinSum[b] / relBinCnt[b]).toFixed(1)),
        });
      }
    }
  } else {
    let maxPos = 0;
    for (let i = 0; i < EXACT_BP_CAP; i += 1) {
      if (perBaseCnt[i] > 0) maxPos = i + 1;
    }
    const stride = Math.max(1, Math.ceil(maxPos / 35));
    for (let i = 0; i < maxPos; i += stride) {
      let s = 0;
      let c = 0;
      for (let j = i; j < Math.min(maxPos, i + stride); j += 1) {
        s += perBaseSum[j];
        c += perBaseCnt[j];
      }
      if (c > 0) {
        perBasePoints.push({ label: `${i + 1}`, value: Number((s / c).toFixed(1)) });
      }
    }
  }

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "fastq",
    isGzipped: meta.isGzipped,
    isBgzf: meta.isBgzf,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: totalReads,
    truncatedRows: totalReads > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: {
      Encoding: phredOffset === 64 ? "Phred+64 (auto-detected)" : "Phred+33 (Sanger / Illumina 1.8+)",
      ReadMode: useRelativeBins ? `Long-read (max ${fmtInt(maxObservedReadLen)} bp)` : "Short-read",
    },
    metrics: [
      { label: "Reads", value: fmtInt(totalReads), sub: truncatedQc ? `sampled ${fmtInt(opts.qcLimit)}` : "full file" },
      { label: "Mean Phred Q", value: `Q${meanQ}`, sub: `Q20: ${q20Pct}% | Q30: ${q30Pct}%` },
      { label: "Read Length", value: `${fmtInt(stats.median)} bp`, sub: `min ${fmtInt(stats.min)} / max ${fmtInt(stats.max)}` },
      { label: "GC Content", value: `${gcPct}%` },
      { label: "Total Bases", value: fmtInt(totalSeqBases) },
    ],
    columns: [
      { key: "id", label: "Read ID", mono: true },
      { key: "length", label: "Len", numeric: true, mono: true },
      { key: "meanQ", label: "Mean Q", numeric: true, mono: true },
      { key: "q30Pct", label: "Q30 %", numeric: true, mono: true },
      { key: "gcPct", label: "GC %", numeric: true, mono: true },
      { key: "sequence", label: "Sequence (first 80 bp)", mono: true },
    ],
    rows,
    primaryChart: {
      title: useRelativeBins ? "Per-Read Relative Position Mean Phred Quality" : "Per-Base Mean Phred Quality",
      subtitle: useRelativeBins ? "Normalized read position (0%–100%) vs mean Q" : "Position along read (bp) vs mean Q score",
      kind: "line",
      points: perBasePoints,
    },
    secondaryChart: {
      title: "Read Length Distribution",
      subtitle: `${fmtInt(totalReads)} reads`,
      kind: "bar",
      points: lengthHistogram(lengths, 8),
    },
    warnings,
  };
}

type VcfVariantKind = "SNP" | "INDEL" | "MNP" | "SV" | "SPAN_DEL" | "REF" | "MULTI";

function classifyVcfVariant(refRaw: string, altRaw: string): { kind: VcfVariantKind; isTransition?: boolean } {
  const ref = refRaw.toUpperCase();
  if (!altRaw || altRaw === ".") return { kind: "REF" };

  // Strip gVCF placeholder alleles (<NON_REF>, <*>) before classifying real variant alleles
  const rawAlts = altRaw.split(",").map((a) => a.trim()).filter(Boolean);
  const effectiveAlts = rawAlts.filter((a) => a !== "<NON_REF>" && a !== "<*>");
  if (effectiveAlts.length === 0) return { kind: "REF" };
  if (effectiveAlts.length > 1) return { kind: "MULTI" };

  const alt = effectiveAlts[0].toUpperCase();
  if (alt === "*") return { kind: "SPAN_DEL" };
  if (alt === "." || alt === ref) return { kind: "REF" };
  if (alt.startsWith("<") || alt.includes("[") || alt.includes("]")) return { kind: "SV" };

  if (ref.length === 1 && alt.length === 1) {
    if (SINGLE_BASE_DNA.has(ref) && SINGLE_BASE_DNA.has(alt)) {
      const pair = `${ref}${alt}`;
      const isTransition = pair === "AG" || pair === "GA" || pair === "CT" || pair === "TC";
      return { kind: "SNP", isTransition };
    }
    return { kind: "REF" };
  }
  if (ref.length === alt.length) return { kind: "MNP" };
  return { kind: "INDEL" };
}

const INFO_DP_RE = /(?:^|;)DP=([^;]+)/;
const INFO_AF_RE = /(?:^|;)AF=([^;]+)/;

function parseFirstFinite(raw: string | undefined): number | null {
  if (!raw || raw === ".") return null;
  const first = raw.split(",")[0];
  const n = Number(first);
  return Number.isFinite(n) ? n : null;
}

function parseVcfSampleFields(formatStr: string | undefined, sampleStr: string | undefined): {
  gt: string | null;
  dp: number | null;
  af: number | null;
} {
  if (!formatStr || !sampleStr || sampleStr === ".") return { gt: null, dp: null, af: null };
  const keys = formatStr.split(":");
  const vals = sampleStr.split(":");
  let gt: string | null = null;
  let dp: number | null = null;
  let af: number | null = null;
  let adStr: string | null = null;

  for (let i = 0; i < keys.length && i < vals.length; i += 1) {
    const k = keys[i];
    const v = vals[i];
    if (k === "GT") gt = v;
    else if (k === "DP") dp = parseFirstFinite(v);
    else if (k === "AF" || k === "VAF") af = parseFirstFinite(v);
    else if (k === "AD") adStr = v;
  }

  // Derive AF from AD (ref,alt) if AF/VAF is absent (common in GATK/FreeBayes/Strelka)
  if (af === null && adStr) {
    const nums = adStr.split(",").map(Number);
    if (nums.length >= 2 && nums.every(Number.isFinite)) {
      const sum = nums.reduce((a, b) => a + b, 0);
      if (sum > 0) af = Number((nums[1] / sum).toFixed(4));
    }
  }
  return { gt, dp, af };
}

async function parseVcf(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const warnings: string[] = [];
  const rows: TableRow[] = [];
  const headerMeta: Record<string, string> = {};
  const chromCounts = new Map<string, number>();
  const filterCounts = new Map<string, number>();
  let totalVariants = 0;
  let snps = 0;
  let indels = 0;
  let otherTypes = 0;
  let ts = 0;
  let tv = 0;
  let sampleCount = 0;
  let firstSample = "";
  let truncatedQc = false;

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.replace(/\r$/, "");
    if (!line) return;
    if (line.startsWith("##")) {
      const eq = line.indexOf("=");
      if (eq > 2) {
        const k = line.slice(2, eq);
        if (k === "fileformat" || k === "reference" || k === "source") {
          headerMeta[k] = line.slice(eq + 1);
        }
      }
      return;
    }
    if (line.startsWith("#CHROM")) {
      const cols = line.split("\t");
      sampleCount = Math.max(0, cols.length - 9);
      firstSample = cols[9] ?? "";
      if (sampleCount > 0) {
        headerMeta.samples = cols.slice(9, 14).join(", ") + (sampleCount > 5 ? ` (+${sampleCount - 5} more)` : "");
      }
      return;
    }

    const parts = line.split("\t");
    if (parts.length < 8) return;
    totalVariants += 1;

    const [chrom, posStr, id, ref, alt, qualStr, filter, info] = parts;
    const pos = Number(posStr) || 0;
    const qual = qualStr === "." ? null : Number(qualStr);
    chromCounts.set(chrom, (chromCounts.get(chrom) || 0) + 1);
    filterCounts.set(filter, (filterCounts.get(filter) || 0) + 1);

    const cls = classifyVcfVariant(ref, alt);
    if (cls.kind === "SNP") {
      snps += 1;
      if (cls.isTransition) ts += 1;
      else tv += 1;
    } else if (cls.kind === "INDEL") {
      indels += 1;
    } else {
      otherTypes += 1;
    }

    if (rows.length < opts.rowLimit) {
      const infoDp = parseFirstFinite(info.match(INFO_DP_RE)?.[1]);
      const infoAf = parseFirstFinite(info.match(INFO_AF_RE)?.[1]);
      const sampleParsed = parts.length >= 10 ? parseVcfSampleFields(parts[8], parts[9]) : { gt: null, dp: null, af: null };
      const dp = infoDp ?? sampleParsed.dp;
      const af = infoAf ?? sampleParsed.af;

      const row: TableRow = {
        chrom,
        pos,
        id,
        ref,
        alt,
        type: cls.kind,
        qual: qual !== null && Number.isFinite(qual) ? Number(qual.toFixed(1)) : null,
        filter,
        dp,
        af,
        ...(sampleCount > 0 ? { gt: sampleParsed.gt } : {}),
        info: info.length > 120 ? `${info.slice(0, 120)}…` : info,
      };
      rows.push(row);
    }

    if (totalVariants >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });
  addBgzfWarning(warnings, meta);

  const tstv = tv > 0 ? (ts / tv).toFixed(2) : ts > 0 ? "∞" : "n/a";
  const passCount = filterCounts.get("PASS") || 0;
  const passPct = totalVariants > 0 ? ((passCount / totalVariants) * 100).toFixed(1) : "0.0";

  const columns: ColumnDef[] = [
    { key: "chrom", label: "CHROM", mono: true },
    { key: "pos", label: "POS", numeric: true, mono: true },
    { key: "id", label: "ID", mono: true },
    { key: "ref", label: "REF", mono: true },
    { key: "alt", label: "ALT", mono: true },
    { key: "type", label: "Type" },
    { key: "qual", label: "QUAL", numeric: true, mono: true },
    { key: "filter", label: "FILTER" },
    { key: "dp", label: "DP", numeric: true, mono: true },
    { key: "af", label: "AF", numeric: true, mono: true },
    // Only the first sample is shown; the label says which one so trio/cohort users are not misled.
    ...(sampleCount > 0 ? [{ key: "gt", label: `GT (${firstSample})`, mono: true }] : []),
    { key: "info", label: "INFO", mono: true },
  ];

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "vcf",
    isGzipped: meta.isGzipped,
    isBgzf: meta.isBgzf,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: totalVariants,
    truncatedRows: totalVariants > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta,
    metrics: [
      { label: "Variants", value: fmtInt(totalVariants), sub: truncatedQc ? `sampled ${fmtInt(opts.qcLimit)}` : "full file" },
      { label: "SNPs / Indels", value: `${fmtInt(snps)} / ${fmtInt(indels)}`, sub: otherTypes > 0 ? `Other (SV/MNP/Multi): ${fmtInt(otherTypes)}` : undefined },
      { label: "Ts / Tv Ratio", value: tstv, sub: `Ts: ${fmtInt(ts)} | Tv: ${fmtInt(tv)}` },
      { label: "PASS Rate", value: `${passPct}%`, sub: `${fmtInt(passCount)} PASS` },
      { label: "Samples", value: fmtInt(sampleCount), sub: `${chromCounts.size} contigs` },
    ],
    columns,
    rows,
    primaryChart: {
      title: "Variants per Chromosome (Top 12)",
      subtitle: `${chromCounts.size} contigs observed`,
      kind: "bar",
      points: topCounts(chromCounts, 12),
    },
    secondaryChart: {
      title: "FILTER Distribution",
      subtitle: "PASS vs filtered calls",
      kind: "bar",
      points: topCounts(filterCounts, 8),
    },
    warnings,
  };
}

async function parseBed(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const warnings: string[] = [];
  const rows: TableRow[] = [];
  const lengths: number[] = [];
  const chromCounts = new Map<string, number>();
  const strandCounts = new Map<string, number>();
  const isBedGraph = /\.bedgraph(\.gz|\.bgz)?$/i.test(filePath);
  let totalBp = 0;
  let count = 0;
  let skippedMalformed = 0;
  let truncatedQc = false;

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.trim();
    if (!line || line.startsWith("#") || /^(track|browser)(\s|$)/.test(line)) return;
    const p = line.includes("\t") ? line.split("\t") : line.split(/\s+/);
    if (p.length < 3) {
      skippedMalformed += 1;
      return;
    }
    const chrom = p[0];
    const s = Number(p[1]);
    const e = Number(p[2]);
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < s) {
      skippedMalformed += 1;
      return;
    }
    const len = e - s;
    const name = isBedGraph ? "." : p[3] || ".";
    const rawScore = isBedGraph ? p[3] : p[4];
    const score = rawScore !== undefined && rawScore !== "." ? Number(rawScore) : null;
    const strand = isBedGraph ? "." : p[5] || ".";

    count += 1;
    lengths.push(len);
    totalBp += len;
    chromCounts.set(chrom, (chromCounts.get(chrom) || 0) + 1);
    strandCounts.set(strand, (strandCounts.get(strand) || 0) + 1);

    if (rows.length < opts.rowLimit) {
      rows.push({
        chrom,
        start: s,
        end: e,
        length: len,
        ...(isBedGraph ? {} : { name }),
        score: score !== null && Number.isFinite(score) ? score : null,
        ...(isBedGraph ? {} : { strand }),
      });
    }
    if (count >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });
  if (skippedMalformed > 0) {
    warnings.push(`Skipped ${fmtInt(skippedMalformed)} non-coordinate / header line(s) in BED file.`);
  }
  addBgzfWarning(warnings, meta);

  const stats = computeLengthStats(lengths);
  const columns: ColumnDef[] = isBedGraph
    ? [
        { key: "chrom", label: "Chrom", mono: true },
        { key: "start", label: "Start", numeric: true, mono: true },
        { key: "end", label: "End", numeric: true, mono: true },
        { key: "length", label: "Len", numeric: true, mono: true },
        { key: "score", label: "Value", numeric: true, mono: true },
      ]
    : [
        { key: "chrom", label: "Chrom", mono: true },
        { key: "start", label: "Start", numeric: true, mono: true },
        { key: "end", label: "End", numeric: true, mono: true },
        { key: "length", label: "Len", numeric: true, mono: true },
        { key: "name", label: "Name" },
        { key: "score", label: "Score", numeric: true, mono: true },
        { key: "strand", label: "Strand", mono: true },
      ];

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "bed",
    isGzipped: meta.isGzipped,
    isBgzf: meta.isBgzf,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: count,
    truncatedRows: count > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: { Coordinates: isBedGraph ? "bedGraph 0-based [start, end)" : "0-based half-open [start, end)" },
    metrics: [
      { label: "Intervals", value: fmtInt(count) },
      { label: "Total Span", value: `${fmtInt(totalBp)} bp` },
      { label: "Median Length", value: `${fmtInt(stats.median)} bp`, sub: `min ${fmtInt(stats.min)} / max ${fmtInt(stats.max)}` },
      { label: "Chromosomes", value: fmtInt(chromCounts.size) },
    ],
    columns,
    rows,
    primaryChart: {
      title: "Intervals per Chromosome",
      subtitle: `${chromCounts.size} chromosomes`,
      kind: "bar",
      points: topCounts(chromCounts, 12),
    },
    secondaryChart: {
      title: "Strand Distribution",
      subtitle: "+ / - / unspecified",
      kind: "bar",
      points: topCounts(strandCounts, 5),
    },
    warnings,
  };
}

function safeDecodeGff(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

function extractGffGene(attrs: string): string {
  const m =
    attrs.match(/(?:^|[;\s])gene_name[=\s]+"?([^";]+)"?/i) ||
    attrs.match(/(?:^|;)Name=([^;]+)/i) ||
    attrs.match(/(?:^|;)ID=([^;]+)/i) ||
    attrs.match(/(?:^|[;\s])gene_id\s+"([^"]+)"/i);
  return m ? safeDecodeGff(m[1].trim()) : "";
}

async function parseGff(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const warnings: string[] = [];
  const rows: TableRow[] = [];
  const lengths: number[] = [];
  const typeCounts = new Map<string, number>();
  const chromCounts = new Map<string, number>();
  let count = 0;
  let stoppedAtEmbeddedFasta = false;
  let truncatedQc = false;

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.trim();
    if (!line) return;
    // Must check ##FASTA BEFORE generic '#' comment skip (Prokka/Bakta/NCBI GFF3 files)
    if (line === "##FASTA") {
      stoppedAtEmbeddedFasta = true;
      return false;
    }
    if (line.startsWith("#")) return;
    const p = line.split("\t");
    if (p.length < 9) return;
    const [seqid, source, type, startStr, endStr, , strand, , attrs] = p;
    const s = Number(startStr) || 0;
    const e = Number(endStr) || 0;
    const len = Math.max(0, e - s + 1);

    count += 1;
    lengths.push(len);
    typeCounts.set(type, (typeCounts.get(type) || 0) + 1);
    chromCounts.set(seqid, (chromCounts.get(seqid) || 0) + 1);

    if (rows.length < opts.rowLimit) {
      rows.push({
        chrom: seqid,
        type,
        start: s,
        end: e,
        length: len,
        strand,
        gene: extractGffGene(attrs),
        source,
      });
    }
    if (count >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });
  if (stoppedAtEmbeddedFasta) {
    warnings.push("Stopped cleanly at embedded ##FASTA section (genomic sequence block skipped).");
  }
  addBgzfWarning(warnings, meta);

  const stats = computeLengthStats(lengths);
  return {
    filePath,
    fileName: path.basename(filePath),
    format: "gff",
    isGzipped: meta.isGzipped,
    isBgzf: meta.isBgzf,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: count,
    truncatedRows: count > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: { Coordinates: "1-based closed [start, end]" },
    metrics: [
      { label: "Features", value: fmtInt(count) },
      { label: "Feature Types", value: fmtInt(typeCounts.size) },
      { label: "Median Length", value: `${fmtInt(stats.median)} bp` },
      { label: "Contigs", value: fmtInt(chromCounts.size) },
    ],
    columns: [
      { key: "chrom", label: "SeqID", mono: true },
      { key: "type", label: "Feature" },
      { key: "start", label: "Start", numeric: true, mono: true },
      { key: "end", label: "End", numeric: true, mono: true },
      { key: "length", label: "Len", numeric: true, mono: true },
      { key: "strand", label: "Strand", mono: true },
      { key: "gene", label: "Gene / ID", mono: true },
      { key: "source", label: "Source" },
    ],
    rows,
    primaryChart: {
      title: "Feature Types",
      subtitle: "gene / exon / CDS breakdown",
      kind: "bar",
      points: topCounts(typeCounts, 10),
    },
    secondaryChart: {
      title: "Features per Contig (Top 10)",
      subtitle: `${chromCounts.size} contigs`,
      kind: "bar",
      points: topCounts(chromCounts, 10),
    },
    warnings,
  };
}

function cigarQueryLength(cigar: string): number {
  if (!cigar || cigar === "*") return 0;
  let total = 0;
  const re = /(\d+)([MIDNSHP=X])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cigar)) !== null) {
    const op = m[2];
    if (op === "M" || op === "I" || op === "S" || op === "=" || op === "X") {
      total += Number(m[1]);
    }
  }
  return total;
}

async function parseSam(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const warnings: string[] = [];
  const rows: TableRow[] = [];
  const headerMeta: Record<string, string> = {};
  const chromCounts = new Map<string, number>();
  const flagSummary = new Map<string, number>([
    ["Primary Mapped", 0],
    ["Unmapped", 0],
    ["Proper Pair", 0],
    ["Duplicate", 0],
    ["Secondary/Supp", 0],
  ]);
  let sqCount = 0;
  let rgCount = 0;
  let totalRecords = 0;
  let primaryTotal = 0;
  let primaryMapped = 0;
  let mapqSum = 0;
  let mapqValidCount = 0;
  let mapqUnavailableCount = 0;
  let truncatedQc = false;

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.replace(/\r$/, "");
    if (!line) return;
    if (line.startsWith("@")) {
      if (line.startsWith("@SQ")) sqCount += 1;
      else if (line.startsWith("@RG")) rgCount += 1;
      else if (line.startsWith("@HD")) {
        const so = line.match(/\bSO:([^\t]+)/);
        if (so) headerMeta.SortOrder = so[1];
      }
      return;
    }
    const p = line.split("\t");
    if (p.length < 11) return;
    const [qname, flagStr, rname, posStr, mapqStr, cigar, , , tlenStr, seq] = p;
    const flag = Number(flagStr) || 0;
    const pos = Number(posStr) || 0;
    const mapq = Number(mapqStr) || 0;
    const tlen = Number(tlenStr) || 0;
    const isUnmapped = (flag & 4) !== 0;
    const isSecOrSupp = (flag & (256 | 2048)) !== 0;

    totalRecords += 1;
    if (isSecOrSupp) {
      flagSummary.set("Secondary/Supp", (flagSummary.get("Secondary/Supp") || 0) + 1);
    } else {
      primaryTotal += 1;
      if (isUnmapped) {
        flagSummary.set("Unmapped", (flagSummary.get("Unmapped") || 0) + 1);
      } else {
        primaryMapped += 1;
        flagSummary.set("Primary Mapped", (flagSummary.get("Primary Mapped") || 0) + 1);
        if (rname !== "*") chromCounts.set(rname, (chromCounts.get(rname) || 0) + 1);
        if (mapq === 255) {
          mapqUnavailableCount += 1;
        } else {
          mapqSum += mapq;
          mapqValidCount += 1;
        }
      }
    }
    if (flag & 2) flagSummary.set("Proper Pair", (flagSummary.get("Proper Pair") || 0) + 1);
    if (flag & 1024) flagSummary.set("Duplicate", (flagSummary.get("Duplicate") || 0) + 1);

    if (rows.length < opts.rowLimit) {
      rows.push({
        qname,
        flag,
        chrom: rname,
        pos,
        mapq: mapq === 255 ? null : mapq,
        cigar: cigar.length > 120 ? `${cigar.slice(0, 120)}…` : cigar,
        tlen,
        length: seq === "*" ? cigarQueryLength(cigar) : seq.length,
      });
    }
    if (totalRecords >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });
  addBgzfWarning(warnings, meta);
  if (mapqUnavailableCount > 0) {
    warnings.push(`${fmtInt(mapqUnavailableCount)} mapped alignment(s) have MAPQ=255 (unavailable per SAM spec) and were excluded from Mean MAPQ.`);
  }

  headerMeta.References = `${sqCount} @SQ contigs${rgCount > 0 ? `, ${rgCount} @RG` : ""}`;
  const mappedPct = primaryTotal > 0 ? ((primaryMapped / primaryTotal) * 100).toFixed(1) : "0.0";
  const meanMapq = mapqValidCount > 0 ? (mapqSum / mapqValidCount).toFixed(1) : "n/a";

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "sam",
    isGzipped: meta.isGzipped,
    isBgzf: meta.isBgzf,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: totalRecords,
    truncatedRows: totalRecords > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta,
    metrics: [
      { label: "Alignments", value: fmtInt(totalRecords), sub: `${fmtInt(primaryTotal)} primary` },
      { label: "Primary Mapped", value: `${mappedPct}%`, sub: `${fmtInt(primaryMapped)} mapped` },
      { label: "Mean MAPQ", value: meanMapq, sub: "mapped, MAPQ≠255" },
      { label: "Duplicates", value: fmtInt(flagSummary.get("Duplicate") || 0) },
    ],
    columns: [
      { key: "qname", label: "QNAME", mono: true },
      { key: "flag", label: "FLAG", numeric: true, mono: true },
      { key: "chrom", label: "RNAME", mono: true },
      { key: "pos", label: "POS", numeric: true, mono: true },
      { key: "mapq", label: "MAPQ", numeric: true, mono: true },
      { key: "cigar", label: "CIGAR", mono: true },
      { key: "tlen", label: "TLEN", numeric: true, mono: true },
      { key: "length", label: "Seq Len", numeric: true, mono: true },
    ],
    rows,
    primaryChart: {
      title: "Primary Alignments per Reference (Top 12)",
      subtitle: `${chromCounts.size} mapped contigs`,
      kind: "bar",
      points: topCounts(chromCounts, 12),
    },
    secondaryChart: {
      title: "SAM FLAG Breakdown",
      subtitle: "Alignment QC categories",
      kind: "bar",
      points: [...flagSummary.entries()].map(([label, value]) => ({ label, value })),
    },
    warnings,
  };
}

export async function parseBioFile(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const fmt: BioFormat | null = opts.format ?? detectBioFormat(filePath);
  if (!fmt) {
    throw new Error(`Unsupported genomics file format: ${path.basename(filePath)}`);
  }
  switch (fmt) {
    case "fasta": return parseFasta(filePath, opts);
    case "fastq": return parseFastq(filePath, opts);
    case "vcf": return parseVcf(filePath, opts);
    case "bed": return parseBed(filePath, opts);
    case "gff": return parseGff(filePath, opts);
    case "sam": return parseSam(filePath, opts);
  }
}
