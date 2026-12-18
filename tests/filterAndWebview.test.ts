import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { filterTableRows, isProQuerySyntax } from "../src/parsers/filterEngine.js";
import { exportStandaloneHtmlReport } from "../src/parsers/exporter.js";
import { renderErrorWebviewHtml, renderInspectorWebviewHtml } from "../src/webview/inspectorHtml.js";
import type { ColumnDef, ParsedFileReport, TableRow } from "../src/parsers/types.js";

const VCF_COLS: ColumnDef[] = [
  { key: "chrom", label: "CHROM", mono: true },
  { key: "pos", label: "POS", numeric: true, mono: true },
  { key: "qual", label: "QUAL", numeric: true, mono: true },
  { key: "filter", label: "FILTER" },
  { key: "dp", label: "DP", numeric: true, mono: true },
  { key: "info", label: "INFO", mono: true },
];

const VCF_ROWS: TableRow[] = [
  { chrom: "chr1", pos: 1500, qual: 99, filter: "PASS", dp: 42, info: "GENE=BRCA1" },
  { chrom: "chr1", pos: 50000, qual: 20, filter: "LowQual", dp: 8, info: "GENE=TP53" },
  { chrom: "chr2", pos: 2500, qual: 65, filter: "PASS", dp: 30, info: "GENE=EGFR" },
];

test("filterTableRows supports case-insensitive column aliases, quoted values, &&/||, and genomic regions", () => {
  // Uppercase header names QUAL / FILTER / RNAME work seamlessly
  const passHigh = filterTableRows(VCF_ROWS, VCF_COLS, 'QUAL>=30 && FILTER=="PASS"', true);
  assert.equal(passHigh.length, 2);

  // Shorthand alias RNAME / CHR works
  const chr2Only = filterTableRows(VCF_ROWS, VCF_COLS, "RNAME==chr2 && DP>=25", true);
  assert.equal(chr2Only.length, 1);
  assert.equal(chr2Only[0].pos, 2500);

  // OR branch support
  const orMatch = filterTableRows(VCF_ROWS, VCF_COLS, "DP>=40 || RNAME==chr2", true);
  assert.equal(orMatch.length, 2);

  // Genomic region query (with commas)
  const regionHit = filterTableRows(VCF_ROWS, VCF_COLS, "chr1:1,000-2,000", true);
  assert.equal(regionHit.length, 1);
  assert.equal(regionHit[0].pos, 1500);

  // BED interval overlap query
  const bedCols: ColumnDef[] = [
    { key: "chrom", label: "Chrom" },
    { key: "start", label: "Start", numeric: true },
    { key: "end", label: "End", numeric: true },
  ];
  const bedRows: TableRow[] = [
    { chrom: "chr1", start: 100, end: 500 },
    { chrom: "chr1", start: 1000, end: 1200 },
  ];
  const overlap = filterTableRows(bedRows, bedCols, "chr1:400-600", true);
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].start, 100);

  // Free mode detects Pro syntax and falls back to literal text search
  assert.equal(isProQuerySyntax("QUAL>=30"), true);
  assert.equal(isProQuerySyntax("chr1:100-500"), true);
  assert.equal(isProQuerySyntax("BRCA1"), false);
  const freeText = filterTableRows(VCF_ROWS, VCF_COLS, "brca1", false);
  assert.equal(freeText.length, 1);
});

test("Webview HTML has zero inline style= attributes (strict CSP), proportional SVG bars, and escapes XSS payloads", () => {
  const xssPayload = `"><img src=x onerror=alert(1)></script>`;
  const report: ParsedFileReport = {
    filePath: `/tmp/${xssPayload}.vcf.gz`,
    fileName: `${xssPayload}.vcf.gz`,
    format: "vcf",
    isGzipped: true,
    isBgzf: true,
    fileSizeBytes: 2048,
    totalScannedRecords: 10,
    truncatedRows: false,
    truncatedQc: false,
    elapsedMs: 5,
    headerMeta: { source: xssPayload },
    metrics: [{ label: "Variants", value: "10" }],
    columns: VCF_COLS,
    rows: [{ chrom: "chr1", pos: 10, qual: 50, filter: "PASS", dp: 10, info: xssPayload }],
    primaryChart: {
      title: "Variants per Chrom",
      subtitle: "test",
      kind: "bar",
      points: [
        { label: "chr1", value: 100 },
        { label: "chr2", value: 25 },
      ],
    },
    warnings: [`Warning with ${xssPayload}`],
  };

  const html = renderInspectorWebviewHtml({ report, isPro: false });

  // Strict CSP: ZERO inline style="" attributes allowed!
  assert.equal(/\sstyle="/i.test(html), false, "Found inline style= attribute that would be blocked by strict nonce CSP");

  // Proportional SVG bar widths (100 vs 25)
  assert.match(html, /<rect x="0" y="0" width="100" height="10" rx="2" class="bar-fg"/);
  assert.match(html, /<rect x="0" y="0" width="25" height="10" rx="2" class="bar-fg"/);

  // XSS properly escaped (no raw <img or raw </script> inside JSON payload)
  assert.equal(html.includes("<img src=x"), false);
  assert.equal(html.includes(`"info":""><img`), false);

  // Error fallback HTML escapes message and enforces strict CSP
  const errHtml = renderErrorWebviewHtml("Error", xssPayload);
  assert.match(errHtml, /Content-Security-Policy.*default-src 'none'/);
  assert.equal(errHtml.includes("<img src=x"), false);
});

test("Standalone HTML QC report renders SVG polyline for FASTQ line charts", () => {
  const report: ParsedFileReport = {
    filePath: "/tmp/reads.fastq.gz",
    fileName: "reads.fastq.gz",
    format: "fastq",
    isGzipped: true,
    fileSizeBytes: 1024,
    totalScannedRecords: 2,
    truncatedRows: false,
    truncatedQc: false,
    elapsedMs: 2,
    headerMeta: {},
    metrics: [{ label: "Mean Phred Q", value: "Q38.0" }],
    columns: [{ key: "id", label: "Read ID" }],
    rows: [{ id: "r1" }],
    primaryChart: {
      title: "Per-Base Mean Phred Quality",
      subtitle: "bp vs Q",
      kind: "line",
      points: [
        { label: "1", value: 38 },
        { label: "50", value: 35 },
      ],
    },
    warnings: ["Detected legacy Phred+64"],
  };
  const out = exportStandaloneHtmlReport(report, report.rows);
  assert.match(out, /<polyline[^>]*points="/);
  assert.match(out, /Q30/);
  assert.match(out, /Detected legacy Phred\+64/);
});

test("All 6 TextMate grammars are valid JSON with zero variable-length lookbehinds", () => {
  const dir = path.resolve(process.cwd(), "syntaxes");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".tmLanguage.json"));
  assert.equal(files.length, 6);

  for (const file of files) {
    const raw = fs.readFileSync(path.join(dir, file), "utf-8");
    const parsed = JSON.parse(raw) as { patterns: Array<{ match?: string; begin?: string; end?: string }> };
    assert.ok(Array.isArray(parsed.patterns) && parsed.patterns.length > 0, `${file} has patterns`);
    for (const pat of parsed.patterns) {
      for (const key of ["match", "begin", "end"] as const) {
        const reStr = pat[key];
        if (!reStr) continue;
        // Oniguruma forbids variable-length quantifiers (*, +, {m,n}) inside lookbehinds (?<=...)
        assert.equal(
          /\(\?<[=!][^)]*[*+?]/.test(reStr),
          false,
          `Invalid variable-length lookbehind in ${file}: ${reStr}`
        );
        // Must compile cleanly as JS regex too
        assert.doesNotThrow(() => new RegExp(reStr), `Regex failed in ${file}: ${reStr}`);
      }
    }
  }
});
