// Acceptance run: generates realistic genomics files with known ground truth and checks the parsers.
// Usage: npx tsx scripts/acceptance.mts   (prints a Markdown table for QA.md, exit 1 on any failure)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { parseBioFile } from "../src/parsers/bioParsers.js";
import { extractFullSequenceById } from "../src/parsers/streamReader.js";
import type { ParsedFileReport } from "../src/parsers/types.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seqlens-acc-"));
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (s: string) => s[Math.floor(rnd() * s.length)];
const dna = (n: number) => Array.from({ length: n }, () => pick("ACGT")).join("");

function bgzf(data: Buffer, withEof = true): Buffer {
  const blocks: Buffer[] = [];
  for (let off = 0; off < data.length; off += 60000) {
    const chunk = data.subarray(off, off + 60000);
    const cdata = zlib.deflateRawSync(chunk);
    const h = Buffer.from([0x1f, 0x8b, 8, 4, 0, 0, 0, 0, 0, 0xff, 6, 0, 0x42, 0x43, 2, 0, 0, 0]);
    h.writeUInt16LE(18 + cdata.length + 8 - 1, 16);
    const t = Buffer.alloc(8);
    t.writeUInt32LE(zlib.crc32(chunk), 0);
    t.writeUInt32LE(chunk.length, 4);
    blocks.push(h, cdata, t);
  }
  if (withEof) blocks.push(Buffer.from("1f8b08040000000000ff0600424302001b0003000000000000000000", "hex"));
  return Buffer.concat(blocks);
}

function fastq(n: number, len: () => number, q: () => number, offset: number, crlf = false): { text: string; meanQ: number; gc: number } {
  let out = "";
  let qs = 0, qn = 0, gc = 0, bases = 0;
  const nl = crlf ? "\r\n" : "\n";
  for (let i = 0; i < n; i++) {
    const L = len();
    const s = dna(L);
    let qual = "";
    for (let j = 0; j < L; j++) {
      const v = q();
      qs += v; qn++;
      qual += String.fromCharCode(v + offset);
    }
    for (const c of s) if (c === "G" || c === "C") gc++;
    bases += L;
    out += `@read${i} len=${L}${nl}${s}${nl}+${nl}${qual}${nl}`;
  }
  return { text: out, meanQ: qs / qn, gc: (gc / bases) * 100 };
}

type Check = (r: ParsedFileReport) => string | null;
const metric = (r: ParsedFileReport, label: string) => r.metrics.find((m) => m.label === label);
const near = (got: number, want: number, tol: number, what: string) =>
  Math.abs(got - want) <= tol ? null : `${what}: got ${got}, want ${want}`;
const num = (s: string | undefined) => Number(String(s).replace(/[^0-9.\-]/g, ""));

interface Case { name: string; file: string; body: Buffer | string; checks: Check[]; pro?: boolean; expectError?: RegExp }
const cases: Case[] = [];
const PRO = { rowLimit: 5000, qcLimit: 50000 };
const FREE = { rowLimit: 200, qcLimit: 200 };

// FASTQ
const illumina = fastq(1000, () => 150, () => 2 + Math.floor(rnd() * 40), 33);
cases.push({ name: "Illumina 150bp Phred+33", file: "illumina.fastq", body: illumina.text, checks: [
  (r) => (r.headerMeta.Encoding.startsWith("Phred+33") ? null : r.headerMeta.Encoding),
  (r) => near(num(metric(r, "Mean Phred Q")?.value), illumina.meanQ, 0.1, "meanQ"),
  (r) => near(num(metric(r, "GC Content")?.value), illumina.gc, 0.1, "GC"),
  (r) => (r.totalScannedRecords === 1000 ? null : `reads ${r.totalScannedRecords}`),
] });
cases.push({ name: "Illumina gzip", file: "illumina.fastq.gz", body: zlib.gzipSync(illumina.text), checks: [(r) => (r.isGzipped && r.totalScannedRecords === 1000 ? null : "gz read")] });
cases.push({ name: "Illumina BGZF", file: "illumina.fq.bgz", body: bgzf(Buffer.from(illumina.text)), checks: [(r) => (r.isBgzf && r.totalScannedRecords === 1000 && r.warnings.length === 0 ? null : `bgzf ${r.warnings}`)] });
const leg = fastq(500, () => 100, () => 2 + Math.floor(rnd() * 39), 64);
cases.push({ name: "Legacy Illumina 1.5 Phred+64", file: "legacy64.fastq", body: leg.text, checks: [
  (r) => (r.headerMeta.Encoding.startsWith("Phred+64") ? null : r.headerMeta.Encoding),
  (r) => near(num(metric(r, "Mean Phred Q")?.value), leg.meanQ, 0.1, "meanQ"),
] });
const sol = fastq(300, () => 36, () => -5 + Math.floor(rnd() * 45), 64);
cases.push({ name: "Solexa (ASCII 59+)", file: "solexa.fq", body: sol.text, checks: [(r) => (r.headerMeta.Encoding.startsWith("Phred+64") ? null : r.headerMeta.Encoding)] });
const hifi = fastq(60, () => 12000 + Math.floor(rnd() * 8000), () => 26 + Math.floor(rnd() * 68), 33);
cases.push({ name: "PacBio HiFi Q26-93", file: "hifi.fastq.gz", body: zlib.gzipSync(hifi.text), checks: [
  (r) => (r.headerMeta.Encoding.startsWith("Phred+33") ? null : r.headerMeta.Encoding),
  (r) => near(num(metric(r, "Mean Phred Q")?.value), hifi.meanQ, 0.1, "meanQ"),
  (r) => (r.headerMeta.ReadMode.startsWith("Long-read") ? null : "not long-read"),
] });
const ont = fastq(80, () => 500 + Math.floor(rnd() * 40000), () => 3 + Math.floor(rnd() * 25), 33);
cases.push({ name: "ONT 0.5-40kb Q3-27", file: "ont.fastq", body: ont.text, checks: [
  (r) => near(num(metric(r, "Mean Phred Q")?.value), ont.meanQ, 0.1, "meanQ"),
] });
const nova = fastq(400, () => 151, () => (rnd() < 0.8 ? 37 : 25), 33);
cases.push({ name: "NovaSeq binned (Q25/Q37 only)", file: "novaseq.fastq", body: nova.text, checks: [
  (r) => (r.headerMeta.Encoding.startsWith("Phred+33") ? null : r.headerMeta.Encoding),
  (r) => near(num(metric(r, "Mean Phred Q")?.value), nova.meanQ, 0.1, "meanQ"),
] });
const aviti = fastq(400, () => 150, () => 5 + Math.floor(rnd() * 50), 33);
cases.push({ name: "Element AVITI raw Q5-54", file: "aviti.fastq", body: aviti.text, checks: [
  (r) => (r.headerMeta.Encoding.startsWith("Phred+33") ? null : r.headerMeta.Encoding),
] });
const crlf = fastq(100, () => 75, () => 30, 33, true);
cases.push({ name: "CRLF FASTQ", file: "crlf.fastq", body: crlf.text, checks: [
  (r) => (r.warnings.length === 0 && num(metric(r, "Mean Phred Q")?.value) === 30 ? null : `crlf ${r.warnings}`),
] });
cases.push({ name: "Plain FASTQ cut mid-record", file: "cut.fastq", body: illumina.text.slice(0, 50000), checks: [
  (r) => (r.warnings.some((w) => /mid-FASTQ|mismatched/.test(w)) ? null : "no truncation warning"),
] });
const gzFull = zlib.gzipSync(illumina.text);
cases.push({ name: "Truncated gzip (Pro)", file: "trunc.fastq.gz", body: gzFull.subarray(0, Math.floor(gzFull.length / 2)), expectError: /unexpected end|incorrect|EOF/i, checks: [] });
const bgFull = bgzf(Buffer.from(illumina.text), false);
cases.push({ name: "BGZF without EOF block", file: "noeof.fastq.bgz", body: bgFull, checks: [(r) => (r.warnings.some((w) => /EOF marker/.test(w)) ? null : "no EOF warning")] });
const big = fastq(60000, () => 50, () => 35, 33);
cases.push({ name: "60k reads, Free limits", file: "big_free.fastq", body: big.text, pro: false, checks: [
  (r) => (r.rows.length === 200 && r.totalScannedRecords === 200 && r.truncatedQc ? null : `free rows ${r.rows.length}/${r.totalScannedRecords}`),
] });
cases.push({ name: "60k reads, Pro limits", file: "big_pro.fastq", body: big.text, checks: [
  (r) => (r.rows.length === 5000 && r.totalScannedRecords === 50000 && r.truncatedQc ? null : `pro rows ${r.rows.length}/${r.totalScannedRecords}`),
] });
cases.push({ name: "Plain text named .fastq.gz", file: "notgz.fastq.gz", body: illumina.text, checks: [(r) => (!r.isGzipped && r.totalScannedRecords === 1000 ? null : "misnamed")] });

// VCF
const vcfHead = "##fileformat=VCFv4.2\n##source=GATK\n##FORMAT=<ID=GT,Number=1,Type=String>\n";
const vcfRows = [
  "chr1\t100\trs1\tA\tG\t50\tPASS\tDP=30;AF=0.5\tGT:DP:AD\t0/1:30:15,15\t1/1:20:0,20\t0/0:25:25,0",
  "chr1\t200\t.\tC\tT\t60\tPASS\tDP=40\tGT:DP:AD\t0/1:40:20,20\t./.:.:.\t0/1:10:5,5",
  "chr1\t300\t.\tA\tC\t10\tLowQual\tDP=5\tGT:DP\t0/1:5\t0/0:7\t0/0:9",
  "chr2\t400\t.\tAT\tA\t70\tPASS\tDP=22\tGT:DP\t0/1:22\t0/1:20\t0/0:21",
  "chr2\t500\t.\tG\tGTT\t70\tPASS\tDP=22\tGT:DP\t1/1:22\t0/1:20\t0/0:21",
  "chr2\t600\t.\tG\tA,T\t80\tPASS\tDP=33\tGT:DP\t1/2:33\t0/1:30\t0/0:30",
  "chrX\t700\t.\tAC\tGT\t90\tPASS\tDP=12\tGT:DP\t0/1:12\t0/0:10\t0/0:11",
];
const multi = vcfHead + "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tNA12878\tNA12891\tNA12892\n" + vcfRows.join("\n") + "\n";
cases.push({ name: "VCF trio multi-sample", file: "trio.vcf", body: multi, checks: [
  (r) => (metric(r, "Samples")?.value === "3" ? null : "samples"),
  (r) => (metric(r, "SNPs / Indels")?.value === "3 / 2" ? null : `snp/indel ${metric(r, "SNPs / Indels")?.value}`),
  (r) => (metric(r, "Ts / Tv Ratio")?.value === "2.00" ? null : `tstv ${metric(r, "Ts / Tv Ratio")?.value}`),
  (r) => (r.rows[0].af === 0.5 && r.rows[1].af === 0.5 && r.rows[1].dp === 40 ? null : `af/dp ${r.rows[1].af}/${r.rows[1].dp}`),
] });
cases.push({ name: "VCF trio BGZF", file: "trio.vcf.gz", body: bgzf(Buffer.from(multi)), checks: [(r) => (r.isBgzf && r.totalScannedRecords === 7 ? null : "bgzf vcf")] });
const gvcf = vcfHead + "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tS1\n" + [
  "chr1\t1\t.\tN\t<NON_REF>\t.\t.\tEND=99\tGT:DP\t0/0:30",
  "chr1\t100\t.\tA\tG,<NON_REF>\t50\t.\tDP=30\tGT:DP\t0/1:30",
  "chr1\t150\t.\tA\t*,C\t50\t.\tDP=30\tGT:DP\t1/2:30",
  "chr1\t200\t.\tN\t<DEL>\t40\tPASS\tSVTYPE=DEL;END=900\tGT\t0/1",
].join("\n") + "\n";
cases.push({ name: "gVCF NON_REF / SV / *", file: "sample.g.vcf", body: gvcf, checks: [
  (r) => (metric(r, "SNPs / Indels")?.value === "1 / 0" ? null : `gvcf ${metric(r, "SNPs / Indels")?.value}`),
] });
cases.push({ name: "Empty VCF", file: "empty.vcf", body: "", checks: [(r) => (r.totalScannedRecords === 0 ? null : "empty")] });

// FASTA
const contigs = [5000, 3000, 2000, 1000, 500].map((L, i) => `>ctg${i + 1} len=${L}\n${(dna(L).toLowerCase().slice(0, 100) + dna(L - 100)).replace(/(.{60})/g, "$1\n")}\n`).join("");
cases.push({ name: "Assembly FASTA N50", file: "asm.fasta", body: contigs, checks: [
  (r) => (metric(r, "N50 / L50")?.value === "3,000" && metric(r, "N50 / L50")?.sub === "L50 = 2" ? null : `n50 ${metric(r, "N50 / L50")?.value}`),
  (r) => (metric(r, "Total Length")?.value === "11,500 bp" ? null : "total"),
] });
cases.push({ name: "FASTA gzip soft-masked + N", file: "asm.fa.gz", body: zlib.gzipSync(">chr1\nacgtNNNNNNACGT\n>chr2\nGGCCnnAATT\n"), checks: [
  (r) => (metric(r, "GC Content")?.sub === "Ambig/N: 8" && metric(r, "GC Content")?.value === "50.00%" ? null : `gc ${metric(r, "GC Content")?.value} ${metric(r, "GC Content")?.sub}`),
] });
cases.push({ name: "Protein FASTA", file: "prot.faa", body: ">sp|P69905|HBA_HUMAN Hemoglobin\nMVLSPADKTNVKAAWGKVGAHAGEYGAEALERMFLSFPTTKTYFPHF\n", checks: [(r) => (r.isProtein ? null : "not protein")] });

// BED / GFF / SAM
cases.push({ name: "BED6", file: "peaks.bed", body: "track name=x\nchr1\t0\t100\tp1\t5\t+\nchr1\t200\t260\tp2\t7\t-\nchr2\t10\t20\tp3\t0\t.\n", checks: [
  (r) => (metric(r, "Total Span")?.value === "170 bp" && r.totalScannedRecords === 3 ? null : "bed span"),
] });
cases.push({ name: "bedGraph", file: "cov.bedgraph", body: "chr1\t0\t10\t1.5\nchr1\t10\t30\t2\n", checks: [(r) => (r.rows[1].score === 2 ? null : "bedgraph value")] });
cases.push({ name: "narrowPeak gzip", file: "x.narrowPeak.gz", body: zlib.gzipSync("chr1\t100\t500\tpeak1\t900\t.\t12.5\t-1\t3.2\t200\n"), checks: [(r) => (r.rows[0].length === 400 ? null : "narrowPeak")] });
cases.push({ name: "GFF3 Prokka with ##FASTA", file: "prokka.gff3", body: "##gff-version 3\nctg1\tProdigal\tgene\t1\t300\t.\t+\t.\tID=g1;Name=dnaA%2C1\nctg1\tProdigal\tCDS\t1\t300\t.\t+\t0\tID=c1;Parent=g1\n##FASTA\n>ctg1\nACGT\n", checks: [
  (r) => (r.totalScannedRecords === 2 && r.rows[0].gene === "dnaA,1" && r.rows[0].length === 300 ? null : `gff ${r.rows[0]?.gene}`),
] });
cases.push({ name: "GTF Ensembl", file: "genes.gtf.gz", body: zlib.gzipSync('1\tensembl\tgene\t11869\t14409\t.\t+\t.\tgene_id "ENSG00000223972"; gene_name "DDX11L1";\n'), checks: [(r) => (r.rows[0].gene === "DDX11L1" ? null : "gtf gene")] });
const sam = "@HD\tVN:1.6\tSO:coordinate\n@SQ\tSN:chr1\tLN:1000\n" + [
  "r1\t99\tchr1\t10\t60\t50M\t=\t100\t140\t" + dna(50) + "\t*",
  "r1\t147\tchr1\t100\t60\t50M\t=\t10\t-140\t" + dna(50) + "\t*",
  "r2\t4\t*\t0\t0\t*\t*\t0\t0\t" + dna(50) + "\t*",
  "r3\t256\tchr1\t300\t0\t50M\t*\t0\t0\t*\t*",
  "r4\t0\tchr1\t400\t255\t50M\t*\t0\t0\t" + dna(50) + "\t*",
  "r5\t1024\tchr1\t500\t30\t50M\t*\t0\t0\t" + dna(50) + "\t*",
].join("\n") + "\n";
cases.push({ name: "SAM flags / MAPQ 255", file: "aln.sam", body: sam, checks: [
  (r) => (metric(r, "Mean MAPQ")?.value === "50.0" && metric(r, "Primary Mapped")?.value === "80.0%" ? null : `sam ${metric(r, "Mean MAPQ")?.value} ${metric(r, "Primary Mapped")?.value}`),
] });

const lines = ["| # | Case | File | Records | Rows | ms | Result |", "|---|---|---|---|---|---|---|"];
let fails = 0;
for (const [i, c] of cases.entries()) {
  const fp = path.join(dir, c.file);
  fs.writeFileSync(fp, c.body);
  let res = "";
  let rec = "-", rows = "-", ms = "-";
  try {
    const r = await parseBioFile(fp, c.pro === false ? FREE : PRO);
    rec = String(r.totalScannedRecords); rows = String(r.rows.length); ms = String(r.elapsedMs);
    const errs = c.expectError ? [`expected error ${c.expectError}`] : c.checks.map((f) => f(r)).filter(Boolean);
    res = errs.length ? `FAIL: ${errs.join("; ")}` : "ok";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    res = c.expectError?.test(msg) ? `ok (error: ${msg})` : `FAIL: threw ${msg}`;
  }
  if (res.startsWith("FAIL")) fails++;
  lines.push(`| ${i + 1} | ${c.name} | \`${c.file}\` | ${rec} | ${rows} | ${ms} | ${res} |`);
}

// Pro sequence tool on a gzipped long read
const ext = await extractFullSequenceById(path.join(dir, "hifi.fastq.gz"), "fastq", "read3");
const revOk = ext && ext.sequence.length === ext.fullLength && ext.fullLength >= 12000;
if (!revOk) fails++;
lines.push(`| ${cases.length + 1} | RevComp extraction (HiFi read3, gz) | \`hifi.fastq.gz\` | 1 | - | - | ${revOk ? "ok" : "FAIL"} |`);

console.log(lines.join("\n"));
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
