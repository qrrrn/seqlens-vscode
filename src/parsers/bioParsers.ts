import path from "node:path";
import { detectBioFormat, streamLines } from "./streamReader.js";
import type { BioFormat, ChartBar, ParsedFileReport, ParseOptions, TableRow } from "./types.js";

const COMPLEMENT_MAP: Record<string, string> = {
  A: "T", T: "A", U: "A", C: "G", G: "C",
  a: "t", t: "a", u: "a", c: "g", g: "c",
  N: "N", n: "n",
};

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

export function reverseComplement(seq: string): string {
  let out = "";
  for (let i = seq.length - 1; i >= 0; i -= 1) {
    const ch = seq[i];
    out += COMPLEMENT_MAP[ch] ?? ch;
  }
  return out;
}

export function translateDna(seq: string, frame = 0): string {
  const clean = seq.toUpperCase().replace(/U/g, "T").replace(/[^ACGTN]/g, "");
  let aa = "";
  for (let i = frame; i + 2 < clean.length; i += 3) {
    const codon = clean.slice(i, i + 3);
    aa += CODON_TABLE[codon] ?? "X";
  }
  return aa;
}

function fmtInt(n: number): string {
  return n.toLocaleString("en-US");
}

function computeN50(lengths: number[]): { n50: number; l50: number; median: number; min: number; max: number } {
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

async function parseFasta(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const rows: TableRow[] = [];
  const lengths: number[] = [];
  let totalBases = 0;
  let gcBases = 0;
  let nBases = 0;
  let nonNucleotideChars = 0;
  let count = 0;
  let truncatedQc = false;

  let curId = "";
  let curDesc = "";
  let curLen = 0;
  let curGc = 0;
  let curN = 0;
  let curPreview = "";

  const flush = () => {
    if (!curId) return;
    count += 1;
    lengths.push(curLen);
    totalBases += curLen;
    gcBases += curGc;
    nBases += curN;
    if (rows.length < opts.rowLimit) {
      const gcPct = curLen > 0 ? Number(((curGc / curLen) * 100).toFixed(1)) : 0;
      rows.push({
        id: curId,
        length: curLen,
        gcPct,
        nCount: curN,
        description: curDesc,
        preview: curPreview,
      });
    }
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
      const spaceIdx = line.search(/\s/);
      curId = spaceIdx === -1 ? line.slice(1) : line.slice(1, spaceIdx);
      curDesc = spaceIdx === -1 ? "" : line.slice(spaceIdx + 1).trim();
      curLen = 0;
      curGc = 0;
      curN = 0;
      curPreview = "";
      return;
    }
    curLen += line.length;
    if (curPreview.length < 80) {
      curPreview += line.slice(0, 80 - curPreview.length);
    }
    for (let i = 0; i < line.length; i += 1) {
      const c = line.charCodeAt(i) | 32; // fast ASCII lowercase
      if (c === 103 || c === 99) curGc += 1; // g / c
      else if (c === 110) curN += 1; // n
      else if (c !== 97 && c !== 116 && c !== 117 && c !== 45) nonNucleotideChars += 1;
    }
  });
  if (!truncatedQc) flush();

  const stats = computeN50(lengths);
  const isProtein = totalBases > 0 && nonNucleotideChars / totalBases > 0.1;
  const gcPct = totalBases > 0 ? ((gcBases / totalBases) * 100).toFixed(2) : "0.00";

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "fasta",
    isGzipped: meta.isGzipped,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: count,
    truncatedRows: count > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: { Molecule: isProtein ? "Protein (Amino Acid)" : "Nucleotide (DNA/RNA)" },
    metrics: [
      { label: "Sequences", value: fmtInt(count), sub: truncatedQc ? `capped at ${fmtInt(opts.qcLimit)}` : "full file" },
      { label: "Total Length", value: `${fmtInt(totalBases)} ${isProtein ? "aa" : "bp"}` },
      { label: "N50 / L50", value: fmtInt(stats.n50), sub: `L50 = ${fmtInt(stats.l50)}` },
      { label: "Min / Med / Max", value: `${fmtInt(stats.min)} / ${fmtInt(stats.median)} / ${fmtInt(stats.max)}` },
      { label: isProtein ? "Type" : "GC Content", value: isProtein ? "Protein" : `${gcPct}%`, sub: isProtein ? undefined : `N bases: ${fmtInt(nBases)}` },
    ],
    columns: [
      { key: "id", label: "Sequence ID", mono: true },
      { key: "length", label: "Length", numeric: true, mono: true },
      { key: "gcPct", label: "GC %", numeric: true, mono: true },
      { key: "nCount", label: "N / Ambig", numeric: true, mono: true },
      { key: "description", label: "Description" },
      { key: "preview", label: "Sequence Preview (first 80)", mono: true },
    ],
    rows,
    primaryChart: {
      title: "Sequence Length Distribution",
      subtitle: `${fmtInt(count)} scanned sequences`,
      kind: "bar",
      points: lengthHistogram(lengths, 10),
    },
    warnings: [],
  };
}

async function parseFastq(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const rows: TableRow[] = [];
  const lengths: number[] = [];
  const perBaseSum = new Float64Array(250);
  const perBaseCnt = new Uint32Array(250);
  let totalReads = 0;
  let totalBases = 0;
  let gcBases = 0;
  let q20Bases = 0;
  let q30Bases = 0;
  let qualSum = 0;
  let truncatedQc = false;

  let mod = 0;
  let curHeader = "";
  let curSeq = "";

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.replace(/\r$/, "");
    if (mod === 0) {
      if (!line) return;
      curHeader = line.startsWith("@") ? line.slice(1) : line;
      mod = 1;
    } else if (mod === 1) {
      curSeq = line;
      mod = 2;
    } else if (mod === 2) {
      mod = 3;
    } else {
      const qual = line;
      mod = 0;
      totalReads += 1;
      const len = curSeq.length;
      lengths.push(len);
      totalBases += len;

      let readGc = 0;
      let readQSum = 0;
      let readQ30 = 0;
      const qLen = Math.min(len, qual.length);
      for (let i = 0; i < len; i += 1) {
        const c = curSeq.charCodeAt(i) | 32;
        if (c === 103 || c === 99) readGc += 1;
      }
      for (let i = 0; i < qLen; i += 1) {
        const q = Math.max(0, qual.charCodeAt(i) - 33);
        readQSum += q;
        if (q >= 20) q20Bases += 1;
        if (q >= 30) {
          q30Bases += 1;
          readQ30 += 1;
        }
        if (i < perBaseSum.length) {
          perBaseSum[i] += q;
          perBaseCnt[i] += 1;
        }
      }
      gcBases += readGc;
      qualSum += readQSum;

      if (rows.length < opts.rowLimit) {
        const id = curHeader.split(/\s/)[0];
        rows.push({
          id,
          length: len,
          meanQ: qLen > 0 ? Number((readQSum / qLen).toFixed(1)) : 0,
          q30Pct: qLen > 0 ? Number(((readQ30 / qLen) * 100).toFixed(1)) : 0,
          gcPct: len > 0 ? Number(((readGc / len) * 100).toFixed(1)) : 0,
          sequence: curSeq.slice(0, 75),
        });
      }

      if (totalReads >= opts.qcLimit) {
        truncatedQc = true;
        return false;
      }
    }
  });

  const stats = computeN50(lengths);
  const meanQ = totalBases > 0 ? (qualSum / totalBases).toFixed(1) : "0.0";
  const q20Pct = totalBases > 0 ? ((q20Bases / totalBases) * 100).toFixed(1) : "0.0";
  const q30Pct = totalBases > 0 ? ((q30Bases / totalBases) * 100).toFixed(1) : "0.0";
  const gcPct = totalBases > 0 ? ((gcBases / totalBases) * 100).toFixed(1) : "0.0";

  const perBasePoints: ChartBar[] = [];
  let maxPos = 0;
  for (let i = 0; i < perBaseCnt.length; i += 1) {
    if (perBaseCnt[i] > 0) maxPos = i + 1;
  }
  const stride = Math.max(1, Math.ceil(maxPos / 30));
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

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "fastq",
    isGzipped: meta.isGzipped,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: totalReads,
    truncatedRows: totalReads > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: { Encoding: "Phred+33 (Sanger / Illumina 1.8+)" },
    metrics: [
      { label: "Reads", value: fmtInt(totalReads), sub: truncatedQc ? `sampled ${fmtInt(opts.qcLimit)}` : "full file" },
      { label: "Mean Phred Q", value: `Q${meanQ}`, sub: `Q20: ${q20Pct}% | Q30: ${q30Pct}%` },
      { label: "Read Length", value: `${fmtInt(stats.median)} bp`, sub: `min ${stats.min} / max ${stats.max}` },
      { label: "GC Content", value: `${gcPct}%` },
      { label: "Total Bases", value: fmtInt(totalBases) },
    ],
    columns: [
      { key: "id", label: "Read ID", mono: true },
      { key: "length", label: "Len", numeric: true, mono: true },
      { key: "meanQ", label: "Mean Q", numeric: true, mono: true },
      { key: "q30Pct", label: "Q30 %", numeric: true, mono: true },
      { key: "gcPct", label: "GC %", numeric: true, mono: true },
      { key: "sequence", label: "Sequence (first 75 bp)", mono: true },
    ],
    rows,
    primaryChart: {
      title: "Per-Base Mean Phred Quality",
      subtitle: "Position along read (bp) vs mean Q score",
      kind: "line",
      points: perBasePoints,
    },
    secondaryChart: {
      title: "Read Length Distribution",
      subtitle: `${fmtInt(totalReads)} reads`,
      kind: "bar",
      points: lengthHistogram(lengths, 8),
    },
    warnings: [],
  };
}

function classifyVcfVariant(ref: string, altRaw: string): { kind: "SNP" | "INDEL" | "MULTI"; isTransition?: boolean } {
  const alts = altRaw.split(",");
  if (alts.length > 1) return { kind: "MULTI" };
  const alt = alts[0];
  if (ref.length === 1 && alt.length === 1 && ref !== "." && alt !== ".") {
    const pair = `${ref.toUpperCase()}${alt.toUpperCase()}`;
    const isTransition = pair === "AG" || pair === "GA" || pair === "CT" || pair === "TC";
    return { kind: "SNP", isTransition };
  }
  return { kind: "INDEL" };
}

function extractInfoNumber(info: string, key: string): number | null {
  const re = new RegExp(`(?:^|;)${key}=([^;]+)`);
  const m = info.match(re);
  if (!m) return null;
  const first = m[1].split(",")[0];
  const n = Number(first);
  return Number.isFinite(n) ? n : null;
}

async function parseVcf(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const rows: TableRow[] = [];
  const headerMeta: Record<string, string> = {};
  const chromCounts = new Map<string, number>();
  const filterCounts = new Map<string, number>();
  let totalVariants = 0;
  let snps = 0;
  let indels = 0;
  let multi = 0;
  let ts = 0;
  let tv = 0;
  let sampleCount = 0;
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
      multi += 1;
    }

    if (rows.length < opts.rowLimit) {
      rows.push({
        chrom,
        pos,
        id,
        ref,
        alt,
        type: cls.kind,
        qual: qual !== null && Number.isFinite(qual) ? Number(qual.toFixed(1)) : null,
        filter,
        dp: extractInfoNumber(info, "DP"),
        af: extractInfoNumber(info, "AF"),
        info: info.length > 120 ? `${info.slice(0, 120)}…` : info,
      });
    }

    if (totalVariants >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });

  const tstv = tv > 0 ? (ts / tv).toFixed(2) : ts > 0 ? "∞" : "n/a";
  const passCount = filterCounts.get("PASS") || 0;
  const passPct = totalVariants > 0 ? ((passCount / totalVariants) * 100).toFixed(1) : "0.0";

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "vcf",
    isGzipped: meta.isGzipped,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: totalVariants,
    truncatedRows: totalVariants > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta,
    metrics: [
      { label: "Variants", value: fmtInt(totalVariants), sub: truncatedQc ? `sampled ${fmtInt(opts.qcLimit)}` : "full file" },
      { label: "SNPs / Indels", value: `${fmtInt(snps)} / ${fmtInt(indels)}`, sub: multi > 0 ? `Multi-allelic: ${fmtInt(multi)}` : undefined },
      { label: "Ts / Tv Ratio", value: tstv, sub: `Ts: ${fmtInt(ts)} | Tv: ${fmtInt(tv)}` },
      { label: "PASS Rate", value: `${passPct}%`, sub: `${fmtInt(passCount)} PASS` },
      { label: "Samples", value: fmtInt(sampleCount), sub: `${chromCounts.size} contigs` },
    ],
    columns: [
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
      { key: "info", label: "INFO", mono: true },
    ],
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
    warnings: [],
  };
}

async function parseBed(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const rows: TableRow[] = [];
  const lengths: number[] = [];
  const chromCounts = new Map<string, number>();
  const strandCounts = new Map<string, number>();
  let totalBp = 0;
  let count = 0;
  let truncatedQc = false;

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("track") || line.startsWith("browser")) return;
    const p = line.split("\t");
    if (p.length < 3) return;
    const chrom = p[0];
    const s = Number(p[1]) || 0;
    const e = Number(p[2]) || 0;
    const len = Math.max(0, e - s);
    const name = p[3] || ".";
    const score = p[4] !== undefined && p[4] !== "." ? Number(p[4]) : null;
    const strand = p[5] || ".";

    count += 1;
    lengths.push(len);
    totalBp += len;
    chromCounts.set(chrom, (chromCounts.get(chrom) || 0) + 1);
    strandCounts.set(strand, (strandCounts.get(strand) || 0) + 1);

    if (rows.length < opts.rowLimit) {
      rows.push({ chrom, start: s, end: e, length: len, name, score: Number.isFinite(score) ? score : null, strand });
    }
    if (count >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });

  const stats = computeN50(lengths);
  return {
    filePath,
    fileName: path.basename(filePath),
    format: "bed",
    isGzipped: meta.isGzipped,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: count,
    truncatedRows: count > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: { Coordinates: "0-based half-open [start, end)" },
    metrics: [
      { label: "Intervals", value: fmtInt(count) },
      { label: "Total Span", value: `${fmtInt(totalBp)} bp` },
      { label: "Median Length", value: `${fmtInt(stats.median)} bp`, sub: `min ${stats.min} / max ${stats.max}` },
      { label: "Chromosomes", value: fmtInt(chromCounts.size) },
    ],
    columns: [
      { key: "chrom", label: "Chrom", mono: true },
      { key: "start", label: "Start", numeric: true, mono: true },
      { key: "end", label: "End", numeric: true, mono: true },
      { key: "length", label: "Len", numeric: true, mono: true },
      { key: "name", label: "Name" },
      { key: "score", label: "Score", numeric: true, mono: true },
      { key: "strand", label: "Strand", mono: true },
    ],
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
    warnings: [],
  };
}

function extractGffGene(attrs: string): string {
  const m =
    attrs.match(/gene_name[=\s]+"?([^";]+)"?/i) ||
    attrs.match(/(?:^|;)Name=([^;]+)/i) ||
    attrs.match(/(?:^|;)ID=([^;]+)/i) ||
    attrs.match(/gene_id\s+"([^"]+)"/i);
  return m ? m[1] : "";
}

async function parseGff(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const rows: TableRow[] = [];
  const lengths: number[] = [];
  const typeCounts = new Map<string, number>();
  const chromCounts = new Map<string, number>();
  let count = 0;
  let truncatedQc = false;

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    if (line === "##FASTA") return false;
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
        source,
        gene: extractGffGene(attrs),
        attributes: attrs.length > 100 ? `${attrs.slice(0, 100)}…` : attrs,
      });
    }
    if (count >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });

  const stats = computeN50(lengths);
  return {
    filePath,
    fileName: path.basename(filePath),
    format: "gff",
    isGzipped: meta.isGzipped,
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
    warnings: [],
  };
}

async function parseSam(filePath: string, opts: ParseOptions): Promise<ParsedFileReport> {
  const start = Date.now();
  const rows: TableRow[] = [];
  const chromCounts = new Map<string, number>();
  const flagSummary = new Map<string, number>([
    ["Mapped", 0],
    ["Unmapped", 0],
    ["Proper Pair", 0],
    ["Duplicate", 0],
    ["Secondary/Supp", 0],
  ]);
  let sqCount = 0;
  let totalReads = 0;
  let mapqSum = 0;
  let truncatedQc = false;

  const meta = await streamLines(filePath, (raw) => {
    const line = raw.replace(/\r$/, "");
    if (!line) return;
    if (line.startsWith("@")) {
      if (line.startsWith("@SQ")) sqCount += 1;
      return;
    }
    const p = line.split("\t");
    if (p.length < 11) return;
    const [qname, flagStr, rname, posStr, mapqStr, cigar, , , tlenStr, seq] = p;
    const flag = Number(flagStr) || 0;
    const pos = Number(posStr) || 0;
    const mapq = Number(mapqStr) || 0;
    const tlen = Number(tlenStr) || 0;

    totalReads += 1;
    mapqSum += mapq;
    if (flag & 4) flagSummary.set("Unmapped", (flagSummary.get("Unmapped") || 0) + 1);
    else {
      flagSummary.set("Mapped", (flagSummary.get("Mapped") || 0) + 1);
      chromCounts.set(rname, (chromCounts.get(rname) || 0) + 1);
    }
    if (flag & 2) flagSummary.set("Proper Pair", (flagSummary.get("Proper Pair") || 0) + 1);
    if (flag & 1024) flagSummary.set("Duplicate", (flagSummary.get("Duplicate") || 0) + 1);
    if (flag & (256 | 2048)) flagSummary.set("Secondary/Supp", (flagSummary.get("Secondary/Supp") || 0) + 1);

    if (rows.length < opts.rowLimit) {
      rows.push({
        qname,
        flag,
        chrom: rname,
        pos,
        mapq,
        cigar,
        tlen,
        length: seq === "*" ? 0 : seq.length,
      });
    }
    if (totalReads >= opts.qcLimit) {
      truncatedQc = true;
      return false;
    }
  });

  const mapped = flagSummary.get("Mapped") || 0;
  const mappedPct = totalReads > 0 ? ((mapped / totalReads) * 100).toFixed(1) : "0.0";
  const meanMapq = totalReads > 0 ? (mapqSum / totalReads).toFixed(1) : "0.0";

  return {
    filePath,
    fileName: path.basename(filePath),
    format: "sam",
    isGzipped: meta.isGzipped,
    fileSizeBytes: meta.fileSizeBytes,
    totalScannedRecords: totalReads,
    truncatedRows: totalReads > rows.length,
    truncatedQc,
    elapsedMs: Date.now() - start,
    headerMeta: { References: `${sqCount} @SQ contigs` },
    metrics: [
      { label: "Alignments", value: fmtInt(totalReads) },
      { label: "Mapped Rate", value: `${mappedPct}%`, sub: `${fmtInt(mapped)} mapped` },
      { label: "Mean MAPQ", value: meanMapq },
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
      title: "Alignments per Reference (Top 12)",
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
    warnings: [],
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
