import crypto from "node:crypto";
import { buildColumnAliasMap } from "../parsers/filterEngine.js";
import type { ParsedFileReport } from "../parsers/types.js";

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Renders bar and line charts using pure SVG geometry attributes (zero inline style="" attributes),
 * so strict nonce-based CSP (`style-src 'nonce-...'`) never strips bar widths.
 */
function renderChartHtml(chart: NonNullable<ParsedFileReport["primaryChart"]>): string {
  if (!chart.points.length) return "";
  const maxVal = Math.max(...chart.points.map((p) => p.value), 1);

  if (chart.kind === "line") {
    const w = 480;
    const h = 135;
    const padL = 32;
    const padR = 12;
    const padT = 12;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const yMax = Math.max(42, Math.ceil(maxVal / 10) * 10);

    const coords = chart.points.map((p, idx) => {
      const x = padL + (chart.points.length === 1 ? plotW / 2 : (idx / (chart.points.length - 1)) * plotW);
      const y = padT + plotH - (p.value / yMax) * plotH;
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), label: p.label, value: p.value };
    });
    const polyline = coords.map((c) => `${c.x},${c.y}`).join(" ");
    const q30Y = Number((padT + plotH - (30 / yMax) * plotH).toFixed(1));
    const q20Y = Number((padT + plotH - (20 / yMax) * plotH).toFixed(1));

    return `<div class="panel">
      <div class="panel-hd"><span>${escapeHtml(chart.title)}</span><span class="muted">${escapeHtml(chart.subtitle)}</span></div>
      <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="${escapeHtml(chart.title)}">
        <line x1="${padL}" y1="${q30Y}" x2="${w - padR}" y2="${q30Y}" class="ref-q30"/>
        <text x="4" y="${q30Y + 3}" class="svg-lbl">Q30</text>
        <line x1="${padL}" y1="${q20Y}" x2="${w - padR}" y2="${q20Y}" class="ref-q20"/>
        <text x="4" y="${q20Y + 3}" class="svg-lbl">Q20</text>
        <polyline class="svg-line" points="${polyline}" />
        ${coords.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="2.5" class="svg-dot"><title>${escapeHtml(c.label)}: Q${c.value}</title></circle>`).join("")}
        <text x="${padL}" y="${h - 4}" class="svg-lbl">${escapeHtml(coords[0].label)}</text>
        <text x="${w - padR}" y="${h - 4}" text-anchor="end" class="svg-lbl">${escapeHtml(coords[coords.length - 1].label)}</text>
      </svg>
    </div>`;
  }

  const bars = chart.points
    .map((p) => {
      const pct = Math.max(2, Math.round((p.value / maxVal) * 100));
      return `<div class="bar-row">
        <span class="bar-lbl" title="${escapeHtml(p.label)}">${escapeHtml(p.label)}</span>
        <svg viewBox="0 0 100 10" preserveAspectRatio="none" class="bar-svg" role="img" aria-label="${escapeHtml(p.label)}: ${p.value}">
          <rect x="0" y="0" width="100" height="10" rx="2" class="bar-bg" />
          <rect x="0" y="0" width="${pct}" height="10" rx="2" class="bar-fg" />
        </svg>
        <span class="bar-val">${p.value.toLocaleString("en-US")}</span>
      </div>`;
    })
    .join("");

  return `<div class="panel">
    <div class="panel-hd"><span>${escapeHtml(chart.title)}</span><span class="muted">${escapeHtml(chart.subtitle)}</span></div>
    <div class="bars">${bars}</div>
  </div>`;
}

export function renderErrorWebviewHtml(title: string, message: string): string {
  const nonce = crypto.randomBytes(16).toString("base64");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}';" />
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family, sans-serif); background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); padding: 24px; line-height: 1.5; }
  .err { background: var(--vscode-inputValidation-errorBackground, rgba(239,68,68,0.12)); border: 1px solid var(--vscode-inputValidation-errorBorder, #ef4444); border-radius: 8px; padding: 14px 16px; max-width: 680px; }
  h2 { margin: 0 0 8px; font-size: 16px; }
  p { margin: 0; font-size: 13px; word-break: break-word; }
</style>
</head>
<body>
  <div class="err">
    <h2>${escapeHtml(title)}</h2>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`;
}

export function renderInspectorWebviewHtml(opts: {
  report: ParsedFileReport;
  isPro: boolean;
}): string {
  const { report, isPro } = opts;
  const nonce = crypto.randomBytes(16).toString("base64");
  const aliases = buildColumnAliasMap(report.columns);

  const safeDataJson = JSON.stringify({
    format: report.format,
    isProtein: Boolean(report.isProtein),
    columns: report.columns,
    aliases,
    rows: report.rows,
    isPro,
  }).replace(/</g, "\\u003c");

  const metaPills = Object.entries(report.headerMeta)
    .map(([k, v]) => `<span class="pill"><b>${escapeHtml(k)}:</b> ${escapeHtml(v)}</span>`)
    .join("");

  const warningsHtml = report.warnings.length
    ? `<div class="warn-box">${report.warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join("")}</div>`
    : "";

  const metricCards = report.metrics
    .map(
      (m) => `<div class="metric">
        <div class="m-lbl">${escapeHtml(m.label)}</div>
        <div class="m-val">${escapeHtml(m.value)}</div>
        ${m.sub ? `<div class="m-sub">${escapeHtml(m.sub)}</div>` : ""}
      </div>`
    )
    .join("");

  const showSeqActions = (report.format === "fasta" || report.format === "fastq") && !report.isProtein;

  const formatHint = !isPro
    ? "Search text across loaded records (Pro unlocks QUAL>=30, chr1:100-500 filters)..."
    : report.format === "vcf"
      ? "Filter e.g. QUAL>=30 && FILTER==PASS  or  chr1:1000-50000  or  DP>=20"
      : report.format === "fastq"
        ? "Filter e.g. meanQ>=30 && len>=100"
        : report.format === "fasta"
          ? "Filter e.g. len>=500 && gcPct>=40"
          : report.format === "sam"
            ? "Filter e.g. MAPQ>=30 && RNAME==chr1  or  chr1:1-10000"
            : "Filter e.g. chr1:10000-50000  or  len>=200";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>SeqLens — ${escapeHtml(report.fileName)}</title>
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px 20px 32px;
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    font-family: var(--vscode-font-family);
    font-size: 13px;
    line-height: 1.45;
  }
  .top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 12px;
  }
  .title-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 16px; font-weight: 600; }
  .badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    text-transform: uppercase;
  }
  .badge-pro { background: #0f766e; color: #ecfeff; }
  .badge-gz { background: #1d4ed8; color: #eff6ff; }
  .muted { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .pill {
    font-size: 11.5px;
    padding: 3px 8px;
    border-radius: 6px;
    background: var(--vscode-sideBar-background);
    border: 1px solid var(--vscode-panel-border);
  }
  .warn-box {
    background: var(--vscode-inputValidation-warningBackground, rgba(245, 158, 11, 0.12));
    border: 1px solid var(--vscode-inputValidation-warningBorder, #d97706);
    border-radius: 8px;
    padding: 8px 12px;
    margin-bottom: 12px;
    font-size: 12px;
  }
  .metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .metric {
    background: var(--vscode-sideBar-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 8px;
    padding: 10px 12px;
  }
  .m-lbl { font-size: 10.5px; text-transform: uppercase; color: var(--vscode-descriptionForeground); letter-spacing: 0.03em; }
  .m-val { font-size: 17px; font-weight: 700; margin-top: 3px; font-family: var(--vscode-editor-font-family); }
  .m-sub { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
  .charts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 12px;
    margin-bottom: 14px;
  }
  .panel {
    background: var(--vscode-sideBar-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 8px;
    padding: 12px 14px;
  }
  .panel-hd {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    font-weight: 600;
    font-size: 12.5px;
    margin-bottom: 10px;
    gap: 8px;
  }
  .svg-chart { width: 100%; height: 135px; display: block; }
  .ref-q30 { stroke: var(--vscode-charts-green, #34d399); stroke-dasharray: 3 3; stroke-opacity: 0.55; }
  .ref-q20 { stroke: var(--vscode-charts-yellow, #fbbf24); stroke-dasharray: 3 3; stroke-opacity: 0.55; }
  .svg-lbl { font-size: 9px; fill: var(--vscode-descriptionForeground); }
  .svg-line { fill: none; stroke: var(--vscode-charts-blue, #22d3ee); stroke-width: 2; }
  .svg-dot { fill: var(--vscode-charts-blue, #22d3ee); }
  .bar-row { display: grid; grid-template-columns: 96px 1fr 58px; align-items: center; gap: 8px; margin-bottom: 5px; font-size: 11.5px; }
  .bar-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--vscode-editor-font-family); }
  .bar-svg { width: 100%; height: 11px; display: block; }
  .bar-bg { fill: var(--vscode-editor-background); }
  .bar-fg { fill: var(--vscode-charts-blue, #22d3ee); }
  .bar-val { text-align: right; font-family: var(--vscode-editor-font-family); color: var(--vscode-descriptionForeground); }
  .pro-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 8px;
    margin-bottom: 12px;
    background: color-mix(in srgb, var(--vscode-charts-blue, #22d3ee) 10%, var(--vscode-sideBar-background));
    border: 1px solid color-mix(in srgb, var(--vscode-charts-blue, #22d3ee) 35%, var(--vscode-panel-border));
  }
  .pro-actions { display: flex; gap: 8px; }
  .pro-hint {
    display: none;
    margin-bottom: 8px;
    padding: 7px 11px;
    border-radius: 6px;
    font-size: 12px;
    background: var(--vscode-inputValidation-infoBackground, rgba(34, 211, 238, 0.12));
    border: 1px solid var(--vscode-inputValidation-infoBorder, #22d3ee);
  }
  .pro-hint.visible { display: block; }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin-bottom: 8px;
  }
  input[type="text"] {
    flex: 1;
    min-width: 240px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    border-radius: 5px;
    padding: 6px 10px;
    font-size: 12.5px;
    font-family: var(--vscode-editor-font-family);
  }
  button {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 5px;
    padding: 6px 10px;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  button:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
  button:disabled { opacity: 0.45; cursor: default; }
  button.primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
  }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
  .table-wrap {
    overflow: auto;
    max-height: 520px;
    border: 1px solid var(--vscode-panel-border);
    border-radius: 8px;
  }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td {
    padding: 6px 9px;
    border-bottom: 1px solid var(--vscode-panel-border);
    text-align: left;
    white-space: nowrap;
    max-width: 340px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--vscode-sideBar-background);
    font-size: 11px;
    text-transform: uppercase;
    color: var(--vscode-descriptionForeground);
    cursor: pointer;
    user-select: none;
  }
  th:hover { color: var(--vscode-editor-foreground); }
  .mono { font-family: var(--vscode-editor-font-family); }
  .num { text-align: right; }
  tbody tr { cursor: pointer; }
  tbody tr:hover td { background: var(--vscode-list-hoverBackground); }
  tbody tr.selected td { background: var(--vscode-list-activeSelectionBackground, rgba(34, 211, 238, 0.18)); color: var(--vscode-list-activeSelectionForeground, inherit); }
  .pager {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-top: 10px;
    font-size: 12px;
  }
  .pager-btns { display: flex; align-items: center; gap: 6px; }
  .footer-note { margin-top: 8px; font-size: 11.5px; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
  <div class="top">
    <div class="title-wrap">
      <h1>${escapeHtml(report.fileName)}</h1>
      <span class="badge">${escapeHtml(report.format)}</span>
      ${report.isBgzf ? '<span class="badge badge-gz">bgzip stream</span>' : report.isGzipped ? '<span class="badge badge-gz">gzip stream</span>' : ""}
      <span class="badge ${isPro ? "badge-pro" : ""}">${isPro ? "Pro Active" : "Free Mode"}</span>
      <span class="muted">${formatBytes(report.fileSizeBytes)} • ${report.elapsedMs} ms • 100% local (zero cloud upload)</span>
    </div>
    <div>
      ${!isPro ? `<button id="btnActivate">Activate Pro Key</button>` : ""}
    </div>
  </div>

  ${metaPills ? `<div class="pills">${metaPills}</div>` : ""}
  ${warningsHtml}
  <div class="metrics">${metricCards}</div>

  <div class="charts">
    ${report.primaryChart ? renderChartHtml(report.primaryChart) : ""}
    ${report.secondaryChart ? renderChartHtml(report.secondaryChart) : ""}
  </div>

  ${
    !isPro
      ? `<div class="pro-bar">
          <div>
            <strong>Need deep streaming (50k rows / 250k QC), expression &amp; region filters (<code>QUAL&gt;=30 &amp;&amp; FILTER==PASS</code>, <code>chr1:100-500</code>), or TSV/HTML QC reports?</strong>
            <div class="muted">One-time €29 lifetime license via Polar.sh — 100% offline-friendly on Remote-SSH HPC clusters.</div>
          </div>
          <div class="pro-actions">
            <button class="primary" id="btnBuyPro">Get SeqLens Pro (€29)</button>
          </div>
        </div>`
      : ""
  }

  <div class="toolbar">
    <input type="text" id="filterInput" placeholder="${escapeHtml(formatHint)}" />
    <span class="muted" id="rowCount"></span>
    <button id="btnExportTsv">${isPro ? "Export TSV" : "Export TSV (Pro)"}</button>
    <button id="btnExportJson">${isPro ? "Export JSON" : "Export JSON (Pro)"}</button>
    <button id="btnExportHtml">${isPro ? "HTML QC Report" : "HTML QC Report (Pro)"}</button>
    ${showSeqActions ? `<button id="btnRevComp">${isPro ? "RevComp & 6-Frame" : "RevComp & 6-Frame (Pro)"}</button>` : ""}
    ${report.truncatedRows || report.truncatedQc ? `<button id="btnDeepScan">${isPro ? "Rescan 50k" : "Deep Scan (Pro)"}</button>` : ""}
  </div>
  <div class="pro-hint" id="proHint">Expression and genomic-region queries (<code>QUAL&gt;=30</code>, <code>FILTER==PASS</code>, <code>chr1:100-500</code>) require <strong>SeqLens Pro</strong>. Showing plain text matches in Free mode.</div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          ${report.columns
            .map(
              (c) =>
                `<th data-key="${escapeHtml(c.key)}" data-label="${escapeHtml(c.label)}" class="${c.numeric ? "num" : ""}">${escapeHtml(c.label)}</th>`
            )
            .join("")}
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>

  <div class="pager">
    <span class="muted" id="selectionInfo">Click any row to select it.</span>
    <div class="pager-btns">
      <button id="btnPrev">← Prev</button>
      <span class="muted" id="pageInfo"></span>
      <button id="btnNext">Next →</button>
    </div>
  </div>

  <div class="footer-note">
    Loaded ${report.rows.length.toLocaleString("en-US")} table rows / ${report.totalScannedRecords.toLocaleString("en-US")} scanned records.
    ${!isPro && (report.truncatedRows || report.truncatedQc) ? "Free mode previews up to 200 records. " : ""}
    All parsing runs locally inside your VS Code / Remote-SSH host — zero biological data leaves your machine.
  </div>

<script nonce="${nonce}">
(function() {
  const vscode = acquireVsCodeApi();
  const payload = ${safeDataJson};
  const PAGE_SIZE = 250;
  const REGION_RE = /^([^:\\s]+):([\\d,]+)(?:-([\\d,]+))?$/;
  const PRO_SYNTAX_RE = /(>=|<=|!=|==|>|<|~|&&|\\|\\|)/;

  let sortKey = null;
  let sortAsc = true;
  let currentRows = payload.rows.slice();
  let page = 0;
  let selectedIndex = 0;
  let debounceTimer = null;

  const tbody = document.getElementById("tbody");
  const filterInput = document.getElementById("filterInput");
  const rowCount = document.getElementById("rowCount");
  const proHint = document.getElementById("proHint");
  const pageInfo = document.getElementById("pageInfo");
  const selectionInfo = document.getElementById("selectionInfo");
  const btnPrev = document.getElementById("btnPrev");
  const btnNext = document.getElementById("btnNext");

  function esc(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function stripQuotes(s) {
    const t = s.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      return t.slice(1, -1);
    }
    return t;
  }

  function matchesRegion(row, chrom, sPos, ePos) {
    const rc = row.chrom;
    if (rc === null || rc === undefined) return false;
    if (String(rc).toLowerCase() !== chrom.toLowerCase()) return false;
    if (typeof row.pos === "number") return row.pos >= sPos && row.pos <= ePos;
    if (typeof row.start === "number" && typeof row.end === "number") return row.end >= sPos && row.start <= ePos;
    return false;
  }

  function evalAtom(row, atom) {
    const trimmed = atom.trim();
    if (!trimmed) return true;
    const reg = trimmed.match(REGION_RE);
    if (reg) {
      const s = Number(reg[2].replace(/,/g, ""));
      const e = reg[3] ? Number(reg[3].replace(/,/g, "")) : s;
      if (Number.isFinite(s) && Number.isFinite(e)) {
        return matchesRegion(row, reg[1], Math.min(s, e), Math.max(s, e));
      }
    }
    const m = trimmed.match(/^([a-zA-Z0-9_% ]+?)\\s*(>=|<=|!=|==|>|<|~)\\s*(.+)$/);
    if (m) {
      const rawKey = m[1].trim().toLowerCase();
      const key = payload.aliases[rawKey] || payload.aliases[rawKey.replace(/[^a-z0-9]/g, "")] || m[1].trim();
      const op = m[2];
      const rawVal = stripQuotes(m[3]);
      const cell = row[key];
      if (cell === null || cell === undefined) return false;
      const numVal = Number(rawVal);
      const cellNum = Number(cell);
      if (op === ">=") return Number.isFinite(cellNum) && Number.isFinite(numVal) && cellNum >= numVal;
      if (op === "<=") return Number.isFinite(cellNum) && Number.isFinite(numVal) && cellNum <= numVal;
      if (op === ">") return Number.isFinite(cellNum) && Number.isFinite(numVal) && cellNum > numVal;
      if (op === "<") return Number.isFinite(cellNum) && Number.isFinite(numVal) && cellNum < numVal;
      if (op === "==") return String(cell).toLowerCase() === rawVal.toLowerCase();
      if (op === "!=") return String(cell).toLowerCase() !== rawVal.toLowerCase();
      if (op === "~") return String(cell).toLowerCase().includes(rawVal.toLowerCase());
    }
    const needle = stripQuotes(trimmed).toLowerCase();
    return Object.values(row).some(v => v !== null && v !== undefined && String(v).toLowerCase().includes(needle));
  }

  function applyFilterAndSort() {
    const q = (filterInput.value || "").trim();
    const looksPro = PRO_SYNTAX_RE.test(q) || REGION_RE.test(q);
    proHint.classList.toggle("visible", !payload.isPro && looksPro);
    const matchesQuery = (r) => q.split("||").map(b => b.trim()).filter(Boolean)
      .some(br => br.split("&&").map(a => a.trim()).filter(Boolean).every(a => evalAtom(r, a)));

    if (!q) {
      currentRows = payload.rows.slice();
    } else if (payload.isPro && looksPro) {
      currentRows = payload.rows.filter(matchesQuery);
    } else if (looksPro) {
      // Free mode: substring-matching "qual>=30" blanked the table. Keep all rows and show the
      // real match count as the Pro teaser instead.
      currentRows = payload.rows.slice();
      const hits = payload.rows.filter(matchesQuery).length;
      proHint.textContent = hits + " / " + payload.rows.length + " rows match “" + q +
        "”. Unlock SeqLens Pro to filter, query whole files and export these rows.";
    } else {
      const needle = q.toLowerCase();
      currentRows = payload.rows.filter(r =>
        Object.values(r).some(v => v !== null && v !== undefined && String(v).toLowerCase().includes(needle))
      );
    }

    if (sortKey) {
      currentRows.sort((a, b) => {
        const av = a[sortKey];
        const bv = b[sortKey];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        const cmp = typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
        return sortAsc ? cmp : -cmp;
      });
    }

    page = 0;
    selectedIndex = 0;
    updateSortHeaders();
    renderTable();
  }

  function updateSortHeaders() {
    document.querySelectorAll("th[data-key]").forEach(th => {
      const key = th.getAttribute("data-key");
      const base = th.getAttribute("data-label") || key;
      th.textContent = sortKey === key ? base + (sortAsc ? " ▲" : " ▼") : base;
    });
  }

  function updateSelectionLabel() {
    const r = currentRows[selectedIndex];
    if (!r) {
      selectionInfo.textContent = "No matching rows.";
      return;
    }
    const idLabel = r.id || r.qname || (r.chrom ? r.chrom + ":" + (r.pos ?? r.start) : "#" + (selectedIndex + 1));
    selectionInfo.textContent = "Selected row #" + (selectedIndex + 1) + ": " + idLabel;
  }

  function renderTable() {
    const total = currentRows.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page >= totalPages) page = totalPages - 1;
    const start = page * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);

    let html = "";
    for (let i = start; i < end; i++) {
      const r = currentRows[i];
      html += '<tr data-idx="' + i + '" class="' + (i === selectedIndex ? "selected" : "") + '">';
      for (const c of payload.columns) {
        const cls = (c.mono ? "mono " : "") + (c.numeric ? "num" : "");
        const val = esc(r[c.key]);
        html += '<td class="' + cls.trim() + '" title="' + val + '">' + val + "</td>";
      }
      html += "</tr>";
    }
    tbody.innerHTML = html;
    rowCount.textContent = total.toLocaleString("en-US") + " matching";
    pageInfo.textContent = total === 0
      ? "0 rows"
      : "Page " + (page + 1) + " / " + totalPages + " (" + (start + 1) + "–" + end + ")";
    btnPrev.disabled = page <= 0;
    btnNext.disabled = page >= totalPages - 1;
    updateSelectionLabel();
  }

  tbody.addEventListener("click", (ev) => {
    const tr = ev.target && ev.target.closest ? ev.target.closest("tr[data-idx]") : null;
    if (!tr) return;
    selectedIndex = Number(tr.getAttribute("data-idx")) || 0;
    tbody.querySelectorAll("tr.selected").forEach(el => el.classList.remove("selected"));
    tr.classList.add("selected");
    updateSelectionLabel();
  });

  filterInput.addEventListener("input", () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(applyFilterAndSort, 150);
  });

  btnPrev.addEventListener("click", () => {
    if (page > 0) { page -= 1; renderTable(); }
  });
  btnNext.addEventListener("click", () => {
    const totalPages = Math.max(1, Math.ceil(currentRows.length / PAGE_SIZE));
    if (page < totalPages - 1) { page += 1; renderTable(); }
  });

  document.querySelectorAll("th[data-key]").forEach(th => {
    th.addEventListener("click", () => {
      const key = th.getAttribute("data-key");
      if (sortKey === key) sortAsc = !sortAsc;
      else { sortKey = key; sortAsc = true; }
      applyFilterAndSort();
    });
  });

  document.getElementById("btnExportTsv")?.addEventListener("click", () => {
    vscode.postMessage({ type: "export", format: "tsv", rows: currentRows });
  });
  document.getElementById("btnExportJson")?.addEventListener("click", () => {
    vscode.postMessage({ type: "export", format: "json", rows: currentRows });
  });
  document.getElementById("btnExportHtml")?.addEventListener("click", () => {
    vscode.postMessage({ type: "export", format: "html", rows: currentRows });
  });
  document.getElementById("btnRevComp")?.addEventListener("click", () => {
    const row = currentRows[selectedIndex] || currentRows[0];
    const recordId = row ? String(row.id || "") : "";
    vscode.postMessage({ type: "revcomp", recordId });
  });
  document.getElementById("btnDeepScan")?.addEventListener("click", () => {
    vscode.postMessage({ type: "deepScan" });
  });
  document.getElementById("btnBuyPro")?.addEventListener("click", () => {
    vscode.postMessage({ type: "openCheckout" });
  });
  document.getElementById("btnActivate")?.addEventListener("click", () => {
    vscode.postMessage({ type: "activateLicense" });
  });

  renderTable();
})();
</script>
</body>
</html>`;
}
