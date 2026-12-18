import type { ColumnDef, ParsedFileReport, TableRow } from "./types.js";

function escapeCsvCell(val: string | number | null | undefined, delimiter: "," | "\t"): string {
  const str = val === null || val === undefined ? "" : String(val);
  if (delimiter === "," && /[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str.replace(/[\r\n\t]+/g, " ");
}

export function exportRowsToDelimited(
  columns: ColumnDef[],
  rows: TableRow[],
  delimiter: "," | "\t"
): string {
  const header = columns.map((c) => escapeCsvCell(c.label, delimiter)).join(delimiter);
  const body = rows.map((r) =>
    columns.map((c) => escapeCsvCell(r[c.key], delimiter)).join(delimiter)
  );
  return [header, ...body].join("\n") + "\n";
}

export function exportRowsToJson(report: ParsedFileReport, rows: TableRow[]): string {
  return JSON.stringify(
    {
      fileName: report.fileName,
      format: report.format,
      isGzipped: report.isGzipped,
      totalScannedRecords: report.totalScannedRecords,
      exportedRows: rows.length,
      warnings: report.warnings,
      metrics: report.metrics,
      rows,
    },
    null,
    2
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderReportChart(chart: NonNullable<ParsedFileReport["primaryChart"]>): string {
  if (!chart.points.length) return "";
  const maxVal = Math.max(...chart.points.map((p) => p.value), 1);

  if (chart.kind === "line") {
    const w = 480;
    const h = 145;
    const padL = 34;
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

    return `<section class="card">
      <h3>${escapeHtml(chart.title)}</h3>
      <div class="sub">${escapeHtml(chart.subtitle)}</div>
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:145px;display:block;" role="img" aria-label="${escapeHtml(chart.title)}">
        <line x1="${padL}" y1="${q30Y}" x2="${w - padR}" y2="${q30Y}" stroke="#34d399" stroke-dasharray="3 3" stroke-opacity="0.6"/>
        <text x="4" y="${q30Y + 3}" font-size="9" fill="#94a3b8">Q30</text>
        <line x1="${padL}" y1="${q20Y}" x2="${w - padR}" y2="${q20Y}" stroke="#fbbf24" stroke-dasharray="3 3" stroke-opacity="0.6"/>
        <text x="4" y="${q20Y + 3}" font-size="9" fill="#94a3b8">Q20</text>
        <polyline fill="none" stroke="#22d3ee" stroke-width="2" points="${polyline}" />
        ${coords.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="2.5" fill="#22d3ee"><title>${escapeHtml(c.label)}: Q${c.value}</title></circle>`).join("")}
        <text x="${padL}" y="${h - 4}" font-size="9" fill="#94a3b8">${escapeHtml(coords[0].label)}</text>
        <text x="${w - padR}" y="${h - 4}" text-anchor="end" font-size="9" fill="#94a3b8">${escapeHtml(coords[coords.length - 1].label)}</text>
      </svg>
    </section>`;
  }

  const rows = chart.points
    .map((p) => {
      const pct = Math.max(2, Math.round((p.value / maxVal) * 100));
      return `<div class="bar-row"><span class="lbl">${escapeHtml(p.label)}</span><div class="track"><div class="fill" style="width:${pct}%"></div></div><span class="val">${p.value.toLocaleString("en-US")}</span></div>`;
    })
    .join("");
  return `<section class="card"><h3>${escapeHtml(chart.title)}</h3><div class="sub">${escapeHtml(chart.subtitle)}</div>${rows}</section>`;
}

/**
 * Generates a standalone, zero-dependency HTML QC report ready to archive
 * in electronic lab notebooks, Slack, or supplemental methods.
 */
export function exportStandaloneHtmlReport(report: ParsedFileReport, filteredRows: TableRow[]): string {
  const cards = report.metrics
    .map(
      (m) =>
        `<div class="metric"><div class="m-lbl">${escapeHtml(m.label)}</div><div class="m-val">${escapeHtml(m.value)}</div>${m.sub ? `<div class="m-sub">${escapeHtml(m.sub)}</div>` : ""}</div>`
    )
    .join("");

  const warningsHtml = report.warnings.length
    ? `<div class="warn">${report.warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join("")}</div>`
    : "";

  const previewRows = filteredRows.slice(0, 200);
  const thead = report.columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("");
  const tbody = previewRows
    .map(
      (r) =>
        `<tr>${report.columns
          .map((c) => `<td>${escapeHtml(r[c.key] === null || r[c.key] === undefined ? "" : String(r[c.key]))}</td>`)
          .join("")}</tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>SeqLens QC Report — ${escapeHtml(report.fileName)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 28px; }
  .wrap { max-width: 1120px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { color: #94a3b8; font-size: 13px; margin-bottom: 18px; }
  .warn { background: rgba(251, 191, 36, 0.12); border: 1px solid rgba(251, 191, 36, 0.4); color: #fde68a; border-radius: 8px; padding: 10px 14px; font-size: 12.5px; margin-bottom: 16px; }
  .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .metric { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 14px; }
  .m-lbl { font-size: 11px; text-transform: uppercase; color: #94a3b8; }
  .m-val { font-size: 20px; font-weight: 700; margin-top: 4px; color: #22d3ee; }
  .m-sub { font-size: 11px; color: #cbd5e1; margin-top: 2px; }
  .charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; margin-bottom: 20px; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 16px; }
  .card h3 { font-size: 14px; margin: 0 0 2px; }
  .sub { font-size: 11.5px; color: #94a3b8; margin-bottom: 10px; }
  .bar-row { display: grid; grid-template-columns: 90px 1fr 64px; gap: 8px; align-items: center; margin-bottom: 6px; font-size: 12px; }
  .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #cbd5e1; }
  .track { background: #0f172a; height: 12px; border-radius: 4px; overflow: hidden; }
  .fill { background: linear-gradient(90deg, #22d3ee, #34d399); height: 100%; }
  .val { text-align: right; font-family: monospace; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; background: #1e293b; border-radius: 10px; overflow: hidden; }
  th, td { padding: 8px 10px; border-bottom: 1px solid #334155; text-align: left; }
  th { background: #0f172a; color: #94a3b8; font-size: 11px; text-transform: uppercase; }
  footer { margin-top: 18px; font-size: 11px; color: #64748b; }
</style>
</head>
<body>
<div class="wrap">
  <h1>SeqLens Local QC Report: ${escapeHtml(report.fileName)}</h1>
  <div class="meta">Format: ${report.format.toUpperCase()}${report.isBgzf ? " (bgzip)" : report.isGzipped ? " (gzip)" : ""} • Scanned records: ${report.totalScannedRecords.toLocaleString("en-US")} • Filtered rows: ${filteredRows.length.toLocaleString("en-US")} • Generated locally (zero cloud upload)</div>
  ${warningsHtml}
  <div class="metrics">${cards}</div>
  <div class="charts">
    ${report.primaryChart ? renderReportChart(report.primaryChart) : ""}
    ${report.secondaryChart ? renderReportChart(report.secondaryChart) : ""}
  </div>
  <div class="card">
    <h3>Filtered Records Preview (showing ${previewRows.length} of ${filteredRows.length})</h3>
    <div style="overflow-x:auto;"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>
  </div>
  <footer>Generated locally by SeqLens Pro for VS Code.</footer>
</div>
</body>
</html>`;
}
