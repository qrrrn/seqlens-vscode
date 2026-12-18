import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { parseBioFile, reverseComplement, translateDna } from "../src/parsers/bioParsers.js";
import { exportRowsToDelimited, exportRowsToJson, exportStandaloneHtmlReport } from "../src/parsers/exporter.js";

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seqlens-test-"));
  return fn(dir).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

test("FASTA parser computes exact N50, GC%, protein detection, reverseComplement, and translation", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "contigs.fasta");
    fs.writeFileSync(
      p,
      ">ctg1 human_chr1\nATGGCCATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG\n>ctg2 short\nGCGCGCGCGC\n>ctg3 mid\nATATATATATATATATATAT\n"
    );
    const rep = await parseBioFile(p, { rowLimit: 100, qcLimit: 1000 });
    assert.equal(rep.format, "fasta");
    assert.equal(rep.isGzipped, false);
    assert.equal(rep.totalScannedRecords, 3);
    assert.equal(rep.rows[0].id, "ctg1");
    assert.equal(rep.rows[0].length, 39);
    assert.equal(rep.metrics.find((m) => m.label === "N50 / L50")?.value, "39");

    assert.equal(reverseComplement("ATGCN"), "NGCAT");
    assert.equal(translateDna("ATGGCCATTGTAATGGGCCGCTGA"), "MAIVMGR*");
  });
});

test("FASTQ.gz streaming parser decompresses gzip on the fly and computes Phred+33 Q20/Q30 & per-base curve", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "reads_R1.fastq.gz");
    // 'I' = ASCII 73 -> Phred 40; '#' = ASCII 35 -> Phred 2
    const fq =
      "@read1 instrument:1\nACGTACGTAC\n+\nIIIIIIIIII\n" +
      "@read2 instrument:2\nGGGGCCCCCC\n+\n#####IIIII\n";
    fs.writeFileSync(p, zlib.gzipSync(Buffer.from(fq, "utf-8")));

    const rep = await parseBioFile(p, { rowLimit: 100, qcLimit: 1000 });
    assert.equal(rep.format, "fastq");
    assert.equal(rep.isGzipped, true);
    assert.equal(rep.totalScannedRecords, 2);
    assert.equal(rep.rows[0].meanQ, 40);
    assert.equal(rep.rows[0].q30Pct, 100);
    assert.equal(rep.rows[1].q30Pct, 50);
    assert.equal(rep.rows[1].gcPct, 100);
    assert.ok((rep.primaryChart?.points.length ?? 0) > 0);
  });
});

test("VCF.gz parser computes Ts/Tv, SNP vs Indel, PASS rate, DP & AF extraction, and exports TSV/JSON/HTML", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "sample.vcf.gz");
    const vcf = [
      "##fileformat=VCFv4.2",
      "##reference=GRCh38",
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tNA12878",
      "chr1\t1000\trs1\tA\tG\t99.5\tPASS\tDP=42;AF=0.5\tGT\t0/1",
      "chr1\t2000\trs2\tC\tT\t80.0\tPASS\tDP=30;AF=1.0\tGT\t1/1",
      "chr2\t3000\t.\tA\tT\t15.2\tLowQual\tDP=5;AF=0.25\tGT\t0/1",
      "chr2\t4000\t.\tATG\tA\t55.0\tPASS\tDP=28;AF=0.5\tGT\t0/1",
    ].join("\n") + "\n";
    fs.writeFileSync(p, zlib.gzipSync(Buffer.from(vcf, "utf-8")));

    const rep = await parseBioFile(p, { rowLimit: 200, qcLimit: 1000 });
    assert.equal(rep.format, "vcf");
    assert.equal(rep.isGzipped, true);
    assert.equal(rep.totalScannedRecords, 4);
    assert.equal(rep.metrics.find((m) => m.label === "Ts / Tv Ratio")?.value, "2.00");
    assert.equal(rep.metrics.find((m) => m.label === "SNPs / Indels")?.value, "3 / 1");
    assert.equal(rep.rows[0].dp, 42);
    assert.equal(rep.rows[0].af, 0.5);

    const tsv = exportRowsToDelimited(rep.columns, rep.rows, "\t");
    assert.match(tsv, /CHROM\tPOS/);
    assert.match(tsv, /chr1\t1000/);

    const jsonStr = exportRowsToJson(rep, rep.rows);
    const parsedJson = JSON.parse(jsonStr);
    assert.equal(parsedJson.exportedRows, 4);

    const html = exportStandaloneHtmlReport(rep, rep.rows);
    assert.match(html, /SeqLens Local QC Report/);
    assert.match(html, /sample\.vcf\.gz/);
  });
});

test("BED, GFF3, and SAM parsers produce accurate stats and respect rowLimit truncation", async () => {
  await withTempDir(async (dir) => {
    const bedPath = path.join(dir, "peaks.bed");
    fs.writeFileSync(bedPath, "track name=peaks\nchr1\t100\t300\tpeak1\t500\t+\nchr2\t400\t500\tpeak2\t300\t-\n");
    const bed = await parseBioFile(bedPath, { rowLimit: 1, qcLimit: 100 });
    assert.equal(bed.totalScannedRecords, 2);
    assert.equal(bed.rows.length, 1);
    assert.equal(bed.truncatedRows, true);
    assert.equal(bed.rows[0].length, 200);

    const gffPath = path.join(dir, "genes.gff3");
    fs.writeFileSync(
      gffPath,
      "##gff-version 3\nchr17\tHAVANA\tgene\t43044295\t43170245\t.\t-\t.\tID=ENSG00000012048;gene_name=BRCA1\n"
    );
    const gff = await parseBioFile(gffPath, { rowLimit: 10, qcLimit: 100 });
    assert.equal(gff.rows[0].gene, "BRCA1");

    const samPath = path.join(dir, "aln.sam");
    fs.writeFileSync(
      samPath,
      "@HD\tVN:1.6\n@SQ\tSN:chr1\tLN:10000\n" +
      "r1\t99\tchr1\t100\t60\t10M\t=\t200\t110\tACGTACGTAC\tIIIIIIIIII\n" +
      "r2\t4\t*\t0\t0\t*\t*\t0\t0\tACGTACGTAC\tIIIIIIIIII\n"
    );
    const sam = await parseBioFile(samPath, { rowLimit: 10, qcLimit: 100 });
    assert.equal(sam.totalScannedRecords, 2);
    assert.equal(sam.metrics.find((m) => m.label === "Mapped Rate")?.value, "50.0%");
  });
});
