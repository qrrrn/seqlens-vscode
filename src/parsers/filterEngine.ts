import type { ColumnDef, TableRow } from "./types.js";

/**
 * Builds a case-insensitive alias lookup from column keys & labels to canonical row keys.
 * Examples: "QUAL" -> "qual", "RNAME" -> "chrom", "Len" -> "length", "Feature" -> "type".
 */
export function buildColumnAliasMap(columns: ColumnDef[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const col of columns) {
    map[col.key.toLowerCase()] = col.key;
    map[col.label.toLowerCase()] = col.key;
    map[col.label.toLowerCase().replace(/[^a-z0-9]/g, "")] = col.key;
  }
  // Common genomics shorthand aliases
  if (map.chrom) {
    map.chr = map.chrom;
    map.contig = map.chrom;
    map.seqid = map.chrom;
    map.rname = map.chrom;
  }
  if (map.length) map.len = map.length;
  if (map.meanq) map.q = map.meanq;
  return map;
}

/**
 * True if `row` matches an expression query (`||`/`&&`, column comparisons, `chr:start-end` regions; regions
 * are 1-based inclusive, BED starts are 0-based). Self-contained on purpose: the webview injects this
 * exact function via toString(), so the tested code is the shipped code. Do not reference outer scope.
 */
export function rowMatchesQuery(
  row: TableRow,
  query: string,
  aliases: Record<string, string>,
  format: string
): boolean {
  const unquote = (s: string) => {
    const t = s.trim();
    return (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) ? t.slice(1, -1) : t;
  };
  const atom = (raw: string): boolean => {
    const a = raw.trim();
    const reg = a.match(/^([^:\s]+):([\d,]+)(?:-([\d,]+))?$/);
    if (reg) {
      const x = Number(reg[2].replace(/,/g, ""));
      const y = reg[3] ? Number(reg[3].replace(/,/g, "")) : x;
      const lo = Math.min(x, y);
      const hi = Math.max(x, y);
      if (row.chrom === null || row.chrom === undefined) return false;
      if (String(row.chrom).toLowerCase() !== reg[1].toLowerCase()) return false;
      if (typeof row.pos === "number") return row.pos >= lo && row.pos <= hi;
      if (typeof row.start === "number" && typeof row.end === "number") {
        const start1 = format === "bed" ? row.start + 1 : row.start;
        return row.end >= lo && start1 <= hi;
      }
      return false;
    }
    const m = a.match(/^([a-zA-Z0-9_% ]+?)\s*(>=|<=|!=|==|>|<|~)\s*(.+)$/);
    if (m) {
      const k = m[1].trim().toLowerCase();
      const cell = row[aliases[k] ?? aliases[k.replace(/[^a-z0-9]/g, "")] ?? m[1].trim()];
      if (cell === null || cell === undefined) return false;
      const val = unquote(m[3]);
      const c = Number(cell);
      const v = Number(val);
      const nums = Number.isFinite(c) && Number.isFinite(v);
      const s = String(cell).toLowerCase();
      switch (m[2]) {
        case ">=": return nums && c >= v;
        case "<=": return nums && c <= v;
        case ">": return nums && c > v;
        case "<": return nums && c < v;
        case "==": return s === val.toLowerCase();
        case "!=": return s !== val.toLowerCase();
        default: return s.includes(val.toLowerCase());
      }
    }
    const needle = unquote(a).toLowerCase();
    return Object.values(row).some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(needle));
  };
  return query
    .split("||")
    .map((b) => b.trim())
    .filter(Boolean)
    .some((b) => b.split("&&").map((x) => x.trim()).filter(Boolean).every(atom));
}
