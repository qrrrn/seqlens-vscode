import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildColumnAliasMap, rowMatchesQuery } from "../src/parsers/filterEngine.js";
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

const q = (rows: TableRow[], cols: ColumnDef[], query: string, format = "vcf") =>
  rows.filter((r) => rowMatchesQuery(r, query, buildColumnAliasMap(cols), format));

test("rowMatchesQuery supports case-insensitive column aliases, quoted values, &&/||, and genomic regions", () => {
  assert.equal(q(VCF_ROWS, VCF_COLS, 'QUAL>=30 && FILTER=="PASS"').length, 2);
  const chr2Only = q(VCF_ROWS, VCF_COLS, "RNAME==chr2 && DP>=25");
  assert.equal(chr2Only.length, 1);
  assert.equal(chr2Only[0].pos, 2500);
  assert.equal(q(VCF_ROWS, VCF_COLS, "DP>=40 || RNAME==chr2").length, 2);
  const regionHit = q(VCF_ROWS, VCF_COLS, "chr1:1,000-2,000");
  assert.equal(regionHit.length, 1);
  assert.equal(regionHit[0].pos, 1500);
  assert.equal(q(VCF_ROWS, VCF_COLS, "brca1").length, 1);
});

test("Regression: region queries are 1-based inclusive; BED starts are 0-based, GFF starts 1-based", () => {
  const cols: ColumnDef[] = [
    { key: "chrom", label: "Chrom" },
    { key: "start", label: "Start", numeric: true },
    { key: "end", label: "End", numeric: true },
  ];
  const tiles: TableRow[] = [
    { chrom: "chr1", start: 0, end: 100 },
    { chrom: "chr1", start: 100, end: 200 },
    { chrom: "chr1", start: 200, end: 300 },
  ];
  const starts = (query: string, fmt: string) => q(tiles, cols, query, fmt).map((r) => r.start);
  assert.deepEqual(starts("chr1:101-200", "bed"), [100]);
  assert.deepEqual(starts("chr1:100", "bed"), [0]);
  assert.deepEqual(starts("chr1:1-100", "bed"), [0]);
  // GFF [100,200] is 1-based closed and contains base 100
  assert.deepEqual(starts("chr1:100", "gff"), [0, 100]);
});

test("Webview ships the exact tested rowMatchesQuery (no divergent copy)", () => {
  const html = renderInspectorWebviewHtml({
    report: { filePath: "/x.bed", fileName: "x.bed", format: "bed", isGzipped: false, fileSizeBytes: 1, totalScannedRecords: 0, truncatedRows: false, truncatedQc: false, elapsedMs: 0, headerMeta: {}, metrics: [], columns: VCF_COLS, rows: [], warnings: [] },
    isPro: true,
  });
  assert.ok(html.includes(`const rowMatchesQuery = ((__name) => ${rowMatchesQuery.toString()})((f) => f);`));
  const injected = new Function(`return ((__name) => ${rowMatchesQuery.toString()})((f) => f)`)();
  assert.equal(injected({ chrom: "chr1", start: 200, end: 300 }, "chr1:101-200", {}, "bed"), false);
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
