import crypto from "node:crypto";
import type { ParsedFileReport } from "../parsers/types.js";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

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
        <line x1="${padL}" y1="${q30Y}" x2="${w - padR}" y2="${q30Y}" stroke="var(--vscode-charts-green, #34d399)" stroke-dasharray="3 3" stroke-opacity="0.5"/>
        <text x="4" y="${q30Y + 3}" font-size="9" fill="var(--vscode-descriptionForeground)">Q30</text>
        <line x1="${padL}" y1="${q20Y}" x2="${w - padR}" y2="${q20Y}" stroke="var(--vscode-charts-yellow, #fbbf24)" stroke-dasharray="3 3" stroke-opacity="0.5"/>
        <text x="4" y="${q20Y + 3}" font-size="9" fill="var(--vscode-descriptionForeground)">Q20</text>
        <polyline fill="none" stroke="var(--vscode-charts-blue, #22d3ee)" stroke-width="2" points="${polyline}" />
        ${coords.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="2.5" fill="var(--vscode-charts-blue, #22d3ee)"><title>Pos ${escapeHtml(c.label)}: Q${c.value}</title></circle>`).join("")}
        <text x="${padL}" y="${h - 4}" font-size="9" fill="var(--vscode-descriptionForeground)">bp ${escapeHtml(coords[0].label)}</text>
        <text x="${w - padR}" y="${h - 4}" text-anchor="end" font-size="9" fill="var(--vscode-descriptionForeground)">bp ${escapeHtml(coords[coords.length - 1].label)}</text>
      </svg>
    </div>`;
  }

  const bars = chart.points
    .map((p) => {
      const pct = Math.max(2, Math.round((p.value / maxVal) * 100));
      return `<div class="bar-row">
        <span class="bar-lbl" title="${escapeHtml(p.label)}">${escapeHtml(p.label)}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        <span class="bar-val">${p.value.toLocaleString("en-US")}</span>
      </div>`;
    })
    .join("");

  return `<div class="panel">
    <div class="panel-hd"><span>${escapeHtml(chart.title)}</span><span class="muted">${escapeHtml(chart.subtitle)}</span></div>
    <div class="bars">${bars}</div>
  </div>`;
}

export function renderInspectorWebviewHtml(opts: {
  report: ParsedFileReport;
  isPro: boolean;
  checkoutUrl: string;
}): string {
  const { report, isPro, checkoutUrl } = opts;
  const nonce = crypto.randomBytes(16).toString("base64");
  const safeDataJson = JSON.stringify({
    format: report.format,
    columns: report.columns,
    rows: report.rows,
    isPro,
  }).replace(/</g, "\\u003c");

  const metaPills = Object.entries(report.headerMeta)
    .map(([k, v]) => `<span class="pill"><b>${escapeHtml(k)}:</b> ${escapeHtml(v)}</span>`)
    .join("");

  const metricCards = report.metrics
    .map(
      (m) => `<div class="metric">
        <div class="m-lbl">${escapeHtml(m.label)}</div>
        <div class="m-val">${escapeHtml(m.value)}</div>
        ${m.sub ? `<div class="m-sub">${escapeHtml(m.sub)}</div>` : ""}
      </div>`
    )
    .join("");

  const formatHint =
    report.format === "vcf"
      ? "Filter e.g. qual>=30 && filter==PASS  or  dp>=20"
      : report.format === "fastq"
        ? "Filter e.g. meanQ>=30 && length>=100"
        : report.format === "fasta"
          ? "Filter e.g. length>=500 && gcPct>=40"
          : report.format === "sam"
            ? "Filter e.g. mapq>=30"
            : "Search text or Pro expr e.g. length>=200";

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
  .title-wrap { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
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
  .pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
  .pill {
    font-size: 11.5px;
    padding: 3px 8px;
    border-radius: 6px;
    background: var(--vscode-sideBar-background);
    border: 1px solid var(--vscode-panel-border);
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
  .bar-row { display: grid; grid-template-columns: 92px 1fr 56px; align-items: center; gap: 8px; margin-bottom: 5px; font-size: 11.5px; }
  .bar-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--vscode-editor-font-family); }
  .bar-track { height: 11px; background: var(--vscode-editor-background); border-radius: 4px; overflow: hidden; }
  .bar-fill { height: 100%; background: var(--vscode-charts-blue, #22d3ee); border-radius: 4px; }
  .bar-val { text-align: right; font-family: var(--vscode-editor-font-family); color: var(--vscode-descriptionForeground); }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin-bottom: 10px;
  }
  input[type="text"] {
    flex: 1;
    min-width: 220px;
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
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
  }
  button.primary:hover { background: var(--vscode-button-hoverBackground); }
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
  tr:hover td { background: var(--vscode-list-hoverBackground); }
  .footer-note { margin-top: 10px; font-size: 11.5px; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
  <div class="top">
    <div class="title-wrap">
      <h1>${escapeHtml(report.fileName)}</h1>
      <span class="badge">${escapeHtml(report.format)}</span>
      ${report.isGzipped ? '<span class="badge badge-gz">gzip stream</span>' : ""}
      <span class="badge ${isPro ? "badge-pro" : ""}">${isPro ? "Pro Active" : "Free Mode"}</span>
      <span class="muted">${formatBytes(report.fileSizeBytes)} • ${report.elapsedMs} ms • 100% local (zero cloud upload)</span>
    </div>
    <div>
      ${!isPro ? `<button id="btnActivate">Activate Pro Key</button>` : ""}
    </div>
  </div>

  ${metaPills ? `<div class="pills">${metaPills}</div>` : ""}
  <div class="metrics">${metricCards}</div>

  <div class="charts">
    ${report.primaryChart ? renderChartHtml(report.primaryChart) : ""}
    ${report.secondaryChart ? renderChartHtml(report.secondaryChart) : ""}
  </div>

  ${
    !isPro
      ? `<div class="pro-bar">
          <div>
            <strong>Need deep streaming (50k+ records), multi-condition filters (<code>qual&gt;=30 &amp;&amp; filter==PASS</code>), or TSV/HTML QC report export?</strong>
            <div class="muted">One-time €29 lifetime license via Polar.sh — 100% offline-friendly on Remote-SSH HPC clusters.</div>
          </div>
          <div style="display:flex;gap:8px;">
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
    ${report.format === "fasta" || report.format === "fastq" ? `<button id="btnRevComp">${isPro ? "RevComp First" : "RevComp (Pro)"}</button>` : ""}
    ${report.truncatedRows || report.truncatedQc ? `<button id="btnDeepScan">${isPro ? "Rescan 50k" : "Deep Scan (Pro)"}</button>` : ""}
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          ${report.columns
            .map(
              (c) =>
                `<th data-key="${escapeHtml(c.key)}" class="${c.numeric ? "num" : ""}">${escapeHtml(c.label)}</th>`
            )
            .join("")}
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>

  <div class="footer-note">
    Showing loaded table rows (${report.rows.length.toLocaleString("en-US")} loaded / ${report.totalScannedRecords.toLocaleString("en-US")} scanned).
    ${!isPro && (report.truncatedRows || report.truncatedQc) ? " Free mode previews up to 200 records. " : ""}
    All parsing runs locally inside your VS Code / Remote-SSH host — no biological data ever leaves your machine.
  </div>

<script nonce="${nonce}">
(function() {
  const vscode = acquireVsCodeApi();
  const payload = ${safeDataJson};
  const checkoutUrl = ${JSON.stringify(checkoutUrl)};
  let sortKey = null;
  let sortAsc = true;
  let currentRows = payload.rows.slice();

  const tbody = document.getElementById("tbody");
  const filterInput = document.getElementById("filterInput");
  const rowCount = document.getElementById("rowCount");

  function esc(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function evalProCondition(row, expr) {
    const parts = expr.split("&&").map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      const m = part.match(/^([a-zA-Z0-9_]+)\s*(>=|<=|!=|==|>|<|~)\s*(.+)$/);
      if (!m) {
        const needle = part.toLowerCase();
        const hit = Object.values(row).some(v => v !== null && String(v).toLowerCase().includes(needle));
        if (!hit) return false;
        continue;
      }
      const [, key, op, rawVal] = m;
      const cell = row[key];
      if (cell === null || cell === undefined) return false;
      const numVal = Number(rawVal);
      const cellNum = Number(cell);
      if (op === ">=") { if (!(Number.isFinite(cellNum) && cellNum >= numVal)) return false; }
      else if (op === "<=") { if (!(Number.isFinite(cellNum) && cellNum <= numVal)) return false; }
      else if (op === ">") { if (!(Number.isFinite(cellNum) && cellNum > numVal)) return false; }
      else if (op === "<") { if (!(Number.isFinite(cellNum) && cellNum < numVal)) return false; }
      else if (op === "==") { if (String(cell).toLowerCase() !== rawVal.toLowerCase()) return false; }
      else if (op === "!=") { if (String(cell).toLowerCase() === rawVal.toLowerCase()) return false; }
      else if (op === "~") { if (!String(cell).toLowerCase().includes(rawVal.toLowerCase())) return false; }
    }
    return true;
  }

  function applyFilterAndSort() {
    const q = (filterInput.value || "").trim();
    if (!q) {
      currentRows = payload.rows.slice();
    } else if (payload.isPro && /(>=|<=|!=|==|>|<|~|&&)/.test(q)) {
      currentRows = payload.rows.filter(r => evalProCondition(r, q));
    } else {
      const needle = q.toLowerCase();
      currentRows = payload.rows.filter(r =>
        Object.values(r).some(v => v !== null && String(v).toLowerCase().includes(needle))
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
    renderTable();
  }

  function renderTable() {
    const cap = Math.min(currentRows.length, 500);
    let html = "";
    for (let i = 0; i < cap; i++) {
      const r = currentRows[i];
      html += "<tr>";
      for (const c of payload.columns) {
        const cls = (c.mono ? "mono " : "") + (c.numeric ? "num" : "");
        html += '<td class="' + cls.trim() + '" title="' + esc(r[c.key]) + '">' + esc(r[c.key]) + "</td>";
      }
      html += "</tr>";
    }
    tbody.innerHTML = html;
    rowCount.textContent = currentRows.length + " matching" + (currentRows.length > cap ? " (showing first " + cap + ")" : "");
  }

  filterInput.addEventListener("input", applyFilterAndSort);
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
    const first = currentRows[0];
    const seq = first ? (first.preview || first.sequence || "") : "";
    vscode.postMessage({ type: "revcomp", seq });
  });
  document.getElementById("btnDeepScan")?.addEventListener("click", () => {
    vscode.postMessage({ type: "deepScan" });
  });
  document.getElementById("btnBuyPro")?.addEventListener("click", () => {
    vscode.postMessage({ type: "openCheckout", url: checkoutUrl });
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
