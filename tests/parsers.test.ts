import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { parseBioFile, reverseComplement, translateDna, translateSixFrames } from "../src/parsers/bioParsers.js";
import { extractFullSequenceById } from "../src/parsers/streamReader.js";
import { exportRowsToDelimited, exportRowsToJson, exportStandaloneHtmlReport } from "../src/parsers/exporter.js";

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seqlens-test-"));
  return fn(dir).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

/** Builds a valid RFC 1952 / SAMtools BGZF block (FEXTRA "BC" subfield) + optional 28-byte EOF block. */
function makeBgzf(chunks: string[], includeEof = true): Buffer {
  const blocks: Buffer[] = [];
  for (const text of chunks) {
    const raw = Buffer.from(text, "utf-8");
    const cdata = zlib.deflateRawSync(raw);
    const bsize = 18 + cdata.length + 8 - 1;
    const hdr = Buffer.from([
      0x1f, 0x8b, 0x08, 0x04, 0, 0, 0, 0, 0, 0xff,
      0x06, 0x00, 0x42, 0x43, 0x02, 0x00, bsize & 0xff, (bsize >> 8) & 0xff,
    ]);
    const crc = zlib.crc32(raw);
    const tail = Buffer.alloc(8);
    tail.writeUInt32LE(crc >>> 0, 0);
    tail.writeUInt32LE(raw.length >>> 0, 4);
    blocks.push(hdr, cdata, tail);
  }
  if (includeEof) {
    blocks.push(
      Buffer.from([
        0x1f, 0x8b, 0x08, 0x04, 0, 0, 0, 0, 0, 0xff, 0x06, 0x00, 0x42, 0x43,
        0x02, 0x00, 0x1b, 0x00, 0x03, 0x00, 0, 0, 0, 0, 0, 0, 0, 0,
      ])
    );
  }
  return Buffer.concat(blocks);
}

test("FASTA: N50/L50, leading-space headers, IUPAC degenerate DNA vs Protein, gaps, and full-sequence extraction", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "contigs.fasta");
    const longSeq = "ATG".repeat(1000) + "TAA";
    fs.writeFileSync(
      p,
      `> chr1_spaced human contig\r\n${longSeq.slice(0, 60)}\r\n${longSeq.slice(60)}\r\n` +
      `>deg_dna degenerate_primers\nACGT--RYSWKMBDHV\n`
    );
    const rep = await parseBioFile(p, { rowLimit: 100, qcLimit: 1000 });
    assert.equal(rep.format, "fasta");
    assert.equal(rep.isProtein, false);
    assert.equal(rep.totalScannedRecords, 2);
    assert.equal(rep.rows[0].id, "chr1_spaced");
    assert.equal(rep.rows[0].length, 3003);
    assert.equal(rep.rows[1].length, 14); // 2 '-' gap chars excluded!
    assert.equal(rep.rows[1].nCount, 10); // 10 IUPAC ambiguity chars counted
    assert.ok(rep.warnings.some((w) => /gap/i.test(w)));

    // Full sequence extraction does NOT truncate at 80bp preview
    const full = await extractFullSequenceById(p, "fasta", "chr1_spaced");
    assert.ok(full);
    assert.equal(full.sequence.length, 3003);
    assert.equal(full.truncated, false);

    // Protein FASTA hides GC% column
    const protPath = path.join(dir, "proteins.faa");
    fs.writeFileSync(protPath, ">P04637 TP53\nMEEPQSDPSVEPPLSQETFSDLWKLLPENNVLSPLPSQAM\n");
    const prot = await parseBioFile(protPath, { rowLimit: 100, qcLimit: 1000 });
    assert.equal(prot.isProtein, true);
    assert.equal(prot.columns.some((c) => c.key === "gcPct"), false);
  });
});

test("IUPAC reverseComplement and frame-preserving translateDna / translateSixFrames", () => {
  // Exact IUPAC complements: A-T C-G G-C T-A R-Y Y-R S-S W-W K-M M-K B-V D-H H-D V-B N-N
  assert.equal(reverseComplement("ACGTRYSWKMBDHVN"), "NBDHVKMWSRYACGT");
  assert.equal(reverseComplement("RYSWKMBDHV"), "BDHVKMWSRY");
  assert.equal(reverseComplement("ATG-CN"), "NGCAT");
  // IUPAC ambiguity base 'R' must become 'N' -> 'X' without shifting downstream 'GCT' (A)
  assert.equal(translateDna("ATGRARGCT"), "MXA");
  const six = translateSixFrames("ATGGCCATTGTAATGGGCCGCTGA");
  assert.equal(six.length, 6);
  assert.equal(six[0].sequence, "MAIVMGR*");
});

test("FASTQ.gz: Phred+33, @/+ inside quality strings, Phred+64 auto-detect, long-read binning, and malformed warnings", async () => {
  await withTempDir(async (dir) => {
    // 1. Standard Phred+33 with @ and + in quality line
    const p = path.join(dir, "reads.fastq.gz");
    const fq =
      "@read1 inst:1\nACGTACGTAC\n+\n@+IIIIIIII\n" +
      "@read2 inst:2\nGGGGCCCCCC\n+\n#####IIIII\n";
    fs.writeFileSync(p, zlib.gzipSync(Buffer.from(fq, "utf-8")));
    const rep = await parseBioFile(p, { rowLimit: 100, qcLimit: 1000 });
    assert.equal(rep.isGzipped, true);
    assert.equal(rep.totalScannedRecords, 2);
    assert.equal(rep.rows[0].q30Pct, 90); // '+' = Q10, '@' = Q31, 8x 'I' = Q40

    // 2. Legacy Phred+64 (ASCII 66 'B' = Q2, NOT Q33!)
    const p64 = path.join(dir, "legacy64.fastq");
    fs.writeFileSync(p64, "@old1\nACGTACGTAC\n+\nBBBBBBBBhh\n"); // 8x Q2 + 2x Q40
    const rep64 = await parseBioFile(p64, { rowLimit: 100, qcLimit: 1000 });
    assert.match(rep64.headerMeta.Encoding, /Phred\+64/);
    assert.equal(rep64.rows[0].q30Pct, 20);
    assert.ok(rep64.warnings.some((w) => /Phred\+64/i.test(w)));

    // 2b. PacBio HiFi Phred+33 with no base below Q26 and Q93 ('~') must NOT be read as Phred+64
    const hifi = path.join(dir, "hifi.fastq");
    fs.writeFileSync(hifi, `@m64011/1/ccs\n${"ACGT".repeat(400)}\n+\n${"~".repeat(800)}${"A".repeat(800)}\n`);
    const repHifi = await parseBioFile(hifi, { rowLimit: 100, qcLimit: 1000 });
    assert.doesNotMatch(repHifi.headerMeta.Encoding, /Phred\+64/);
    assert.equal(repHifi.rows[0].q30Pct, 100); // "~" = Q93, "A" = Q32 (Phred+64 would make "A" Q1)
    // 3. Long-read PacBio/ONT (2,000 bp) switches to normalized 0-100% bins
    const longFq = path.join(dir, "ont.fastq");
    fs.writeFileSync(longFq, `@ont1\n${"ACGT".repeat(500)}\n+\n${"I".repeat(2000)}\n`);
    const repLong = await parseBioFile(longFq, { rowLimit: 100, qcLimit: 1000 });
    assert.match(repLong.primaryChart?.title || "", /Relative Position/i);
    assert.equal(repLong.primaryChart?.points.length, 50);

    // 4. Malformed length mismatch & incomplete trailing record produce warnings
    const badFq = path.join(dir, "bad.fastq");
    fs.writeFileSync(badFq, "@r1\nACGTACGT\n+\nIIII\n@truncated\nACGT\n");
    const repBad = await parseBioFile(badFq, { rowLimit: 100, qcLimit: 1000 });
    assert.ok(repBad.warnings.some((w) => /mismatched/i.test(w)));
    assert.ok(repBad.warnings.some((w) => /mid-FASTQ/i.test(w)));
  });
});

test("BGZF multi-member archive, truncated BGZF EOF warning, and corrupt gzip error propagation", async () => {
  await withTempDir(async (dir) => {
    const vcfPart1 = "##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\nchr1\t100\t.\tA\tG\t50\tPASS\tDP=20\n";
    const vcfPart2 = "chr1\t200\t.\tC\tT\t60\tPASS\tDP=25\n";

    // Valid multi-member BGZF with EOF marker
    const goodBgz = path.join(dir, "good.vcf.bgz");
    fs.writeFileSync(goodBgz, makeBgzf([vcfPart1, vcfPart2], true));
    const repGood = await parseBioFile(goodBgz, { rowLimit: 100, qcLimit: 1000 });
    assert.equal(repGood.isBgzf, true);
    assert.equal(repGood.totalScannedRecords, 2);
    assert.equal(repGood.warnings.length, 0);

    // Truncated BGZF missing 28-byte EOF marker triggers warning
    const noEofBgz = path.join(dir, "noeof.vcf.bgz");
    fs.writeFileSync(noEofBgz, makeBgzf([vcfPart1], false));
    const repNoEof = await parseBioFile(noEofBgz, { rowLimit: 100, qcLimit: 1000 });
    assert.ok(repNoEof.warnings.some((w) => /EOF marker/i.test(w)));

    // Truly corrupt gzip MUST throw an error instead of silently returning 0 records
    const corruptGz = path.join(dir, "corrupt.vcf.gz");
    fs.writeFileSync(corruptGz, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef, 0x00, 0x01]));
    await assert.rejects(() => parseBioFile(corruptGz, { rowLimit: 100, qcLimit: 1000 }));
  });
});

test("VCF: spanning deletion '*', SV '<DEL>', gVCF '<NON_REF>', MNP, and FORMAT/sample GT+DP+AF+AD fallback", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "deepvariant.vcf");
    const vcf = [
      "##fileformat=VCFv4.2",
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSAMPLE1",
      "chr1\t100\trs1\tA\tG\t99\tPASS\t.\tGT:DP:VAF\t0/1:45:0.48",
      "chr1\t200\trs2\tC\tT,<NON_REF>\t80\tPASS\t.\tGT:DP:AD\t1/1:30:0,30",
      "chr1\t300\t.\tA\tT\t50\tPASS\tDP=20;AF=0.5\tGT\t0/1",
      "chr1\t400\t.\tA\t*\t40\tPASS\t.\tGT:DP\t0/1:20",
      "chr1\t500\t.\tA\t<DEL>\t70\tPASS\tSVTYPE=DEL\tGT\t0/1",
      "chr1\t600\t.\tAT\tCG\t65\tPASS\t.\tGT\t0/1",
    ].join("\n") + "\n";
    fs.writeFileSync(p, vcf);

    const rep = await parseBioFile(p, { rowLimit: 100, qcLimit: 1000 });
    // Only 3 true SNPs (A>G Ts, C>T gVCF Ts, A>T Tv) -> Ts/Tv MUST be 2.00 (NOT corrupted by '*'!)
    assert.equal(rep.metrics.find((m) => m.label === "Ts / Tv Ratio")?.value, "2.00");
    assert.equal(rep.rows[0].dp, 45);
    assert.equal(rep.rows[0].af, 0.48);
    assert.equal(rep.rows[0].gt, "0/1");
    assert.equal(rep.rows[1].type, "SNP"); // gVCF <NON_REF> stripped
    assert.equal(rep.rows[1].af, 1); // derived from AD=0,30
    assert.equal(rep.rows[3].type, "SPAN_DEL");
    assert.equal(rep.rows[4].type, "SV");
    assert.equal(rep.rows[5].type, "MNP");

    const tsv = exportRowsToDelimited(rep.columns, rep.rows, "\t");
    assert.match(tsv, /GT \(SAMPLE1\)\tINFO/);
    const json = JSON.parse(exportRowsToJson(rep, rep.rows));
    assert.equal(json.exportedRows, 6);
  });
});

test("BED space-delimited + bedGraph, GFF3 ##FASTA termination + URL decode, SAM MAPQ=255 & CIGAR length", async () => {
  await withTempDir(async (dir) => {
    // Space-delimited BED + malformed header skipped with warning
    const bedPath = path.join(dir, "spaced.bed");
    fs.writeFileSync(bedPath, "chrom start end\nchr1 100 350 peak1 420 +\nchr2 500 600 peak2 100 -\n");
    const bed = await parseBioFile(bedPath, { rowLimit: 10, qcLimit: 100 });
    assert.equal(bed.totalScannedRecords, 2);
    assert.equal(bed.rows[0].length, 250);
    assert.ok(bed.warnings.some((w) => /Skipped 1/i.test(w)));

    // bedGraph col 4 -> numeric score
    const bgPath = path.join(dir, "cov.bedgraph");
    fs.writeFileSync(bgPath, "track type=bedGraph\nchr1\t0\t100\t12.5\n");
    const bg = await parseBioFile(bgPath, { rowLimit: 10, qcLimit: 100 });
    assert.equal(bg.rows[0].score, 12.5);

    // GFF3 stops cleanly at ##FASTA and URL-decodes attributes
    const gffPath = path.join(dir, "prokka.gff3");
    fs.writeFileSync(
      gffPath,
      "##gff-version 3\nchr1\tProkka\tgene\t10\t100\t.\t+\t.\tID=g1;Name=dnaA%20protein\n##FASTA\n>chr1\nACGTACGT\n"
    );
    const gff = await parseBioFile(gffPath, { rowLimit: 10, qcLimit: 100 });
    assert.equal(gff.totalScannedRecords, 1);
    assert.equal(gff.rows[0].gene, "dnaA protein");
    assert.ok(gff.warnings.some((w) => /##FASTA/i.test(w)));

    // SAM: MAPQ=255 excluded from Mean MAPQ, secondary not inflating primary mapped %, SEQ='*' length from CIGAR
    const samPath = path.join(dir, "aln.sam");
    fs.writeFileSync(
      samPath,
      "@HD\tVN:1.6\tSO:coordinate\n@SQ\tSN:chr1\tLN:10000\n" +
      "r1\t99\tchr1\t100\t60\t50M2I10S\t=\t200\t110\t*\t*\n" +
      "r2\t99\tchr1\t300\t255\t10M\t=\t400\t110\tACGTACGTAC\tIIIIIIIIII\n" +
      "r3\t256\tchr1\t500\t0\t10M\t*\t0\t0\tACGTACGTAC\tIIIIIIIIII\n" +
      "r4\t4\t*\t0\t0\t*\t*\t0\t0\tACGTACGTAC\tIIIIIIIIII\n"
    );
    const sam = await parseBioFile(samPath, { rowLimit: 10, qcLimit: 100 });
    assert.equal(sam.metrics.find((m) => m.label === "Mean MAPQ")?.value, "60.0");
    assert.equal(sam.metrics.find((m) => m.label === "Primary Mapped")?.value, "66.7%"); // 2 of 3 primary
    assert.equal(sam.rows[0].length, 62); // 50M + 2I + 10S
    assert.equal(sam.rows[1].mapq, null); // MAPQ=255 -> null
    assert.ok(sam.warnings.some((w) => /MAPQ=255/i.test(w)));
  });
});

test("Stress test: 100,000-variant VCF.gz streams fast in preview (200 rows) and full 100k scan", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "big100k.vcf.gz");
    const lines = ["##fileformat=VCFv4.2", "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO"];
    for (let i = 1; i <= 100_000; i += 1) {
      lines.push(`chr${(i % 22) + 1}\t${i * 10}\t.\tA\t${i % 3 === 0 ? "T" : "G"}\t${(i % 90) + 10}\tPASS\tDP=${20 + (i % 40)}`);
    }
    fs.writeFileSync(p, zlib.gzipSync(Buffer.from(lines.join("\n") + "\n", "utf-8")));

    // 1. Free-mode 200-record early-stop preview must finish fast
    const t0 = Date.now();
    const preview = await parseBioFile(p, { rowLimit: 200, qcLimit: 200 });
    const previewMs = Date.now() - t0;
    assert.equal(preview.totalScannedRecords, 200);
    assert.equal(preview.truncatedQc, true);
    assert.ok(previewMs < 500, `Expected fast early-stop preview (<500ms), got ${previewMs}ms`);

    // 2. Full 100k Pro scan
    const full = await parseBioFile(p, { rowLimit: 5000, qcLimit: 100_000 });
    assert.equal(full.totalScannedRecords, 100_000);
    assert.equal(full.rows.length, 5000);
    assert.equal(full.truncatedRows, true);
    assert.equal(full.metrics.find((m) => m.label === "Ts / Tv Ratio")?.value, "2.00");

    // Verify HTML QC export works cleanly on large report
    const html = exportStandaloneHtmlReport(full, full.rows.slice(0, 50));
    assert.match(html, /100,000/);
  });
});

test("Regression: a >256 MiB line (misnamed binary) rejects with an error instead of hanging", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "renamed_bam.sam");
    fs.writeFileSync(p, Buffer.alloc(260 * 1024 * 1024, 65));
    await assert.rejects(parseBioFile(p, { rowLimit: 200, qcLimit: 200 }), /Line longer than 256 MiB/);
  });
});

test("Regression: classic-Mac CR-only and CRLF line endings still split like readline did", async () => {
  await withTempDir(async (dir) => {
    const p = path.join(dir, "cr.fastq");
    fs.writeFileSync(p, "@r1\rACGT\r+\rIIII\r@r2\rACGT\r+\rIIII\r");
    const rep = await parseBioFile(p, { rowLimit: 10, qcLimit: 10 });
    assert.equal(rep.totalScannedRecords, 2);
    assert.equal(rep.warnings.length, 0);
    const p2 = path.join(dir, "crlf.bed");
    fs.writeFileSync(p2, "chr1\t0\t10\r\nchr1\t10\t20");
    assert.equal((await parseBioFile(p2, { rowLimit: 10, qcLimit: 10 })).totalScannedRecords, 2);
  });
});
