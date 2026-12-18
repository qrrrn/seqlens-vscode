import type { ColumnDef, TableRow } from "./types.js";

const GENOMIC_REGION_RE = /^([^:\s]+):([\d,]+)(?:-([\d,]+))?$/;
const PRO_EXPR_RE = /(>=|<=|!=|==|>|<|~|&&|\|\|)/;

/**
 * Returns true if the query uses Pro expression syntax (operators or genomic coordinates).
 */
export function isProQuerySyntax(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  return PRO_EXPR_RE.test(q) || GENOMIC_REGION_RE.test(q);
}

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

function stripQuotes(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function matchesRegion(row: TableRow, chromNeedle: string, startPos: number, endPos: number): boolean {
  const rowChrom = row.chrom;
  if (rowChrom === null || rowChrom === undefined) return false;
  if (String(rowChrom).toLowerCase() !== chromNeedle.toLowerCase()) return false;

  const pos = typeof row.pos === "number" ? row.pos : null;
  if (pos !== null) {
    return pos >= startPos && pos <= endPos;
  }
  const s = typeof row.start === "number" ? row.start : null;
  const e = typeof row.end === "number" ? row.end : null;
  if (s !== null && e !== null) {
    return e >= startPos && s <= endPos;
  }
  return false;
}

function evalSingleAtom(row: TableRow, atom: string, aliases: Record<string, string>): boolean {
  const trimmed = atom.trim();
  if (!trimmed) return true;

  // Genomic region query: chr1:100000-500000 or chr1:12345
  const region = trimmed.match(GENOMIC_REGION_RE);
  if (region) {
    const chrom = region[1];
    const startPos = Number(region[2].replace(/,/g, ""));
    const endPos = region[3] ? Number(region[3].replace(/,/g, "")) : startPos;
    if (Number.isFinite(startPos) && Number.isFinite(endPos)) {
      return matchesRegion(row, chrom, Math.min(startPos, endPos), Math.max(startPos, endPos));
    }
  }

  // Comparison expression: QUAL>=30, FILTER==PASS, RNAME!="chrM", info~BRCA1
  const m = trimmed.match(/^([a-zA-Z0-9_% ]+?)\s*(>=|<=|!=|==|>|<|~)\s*(.+)$/);
  if (m) {
    const rawKey = m[1].trim().toLowerCase();
    const canonicalKey = aliases[rawKey] ?? aliases[rawKey.replace(/[^a-z0-9]/g, "")] ?? m[1].trim();
    const op = m[2];
    const rawVal = stripQuotes(m[3]);
    const cell = row[canonicalKey];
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

  // Fallback substring match across all cells
  const needle = stripQuotes(trimmed).toLowerCase();
  return Object.values(row).some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(needle));
}

/**
 * Evaluates a user query against table rows.
 * - Free mode: fast case-insensitive substring search across all columns.
 * - Pro mode: supports || (OR), && (AND), case-insensitive column aliases (QUAL>=30, RNAME==chr1),
 *   quoted values, and genomic region intervals (chr1:100000-500000).
 */
export function filterTableRows(
  rows: TableRow[],
  columns: ColumnDef[],
  query: string,
  isPro: boolean
): TableRow[] {
  const q = (query || "").trim();
  if (!q) return rows.slice();

  if (!isPro || !isProQuerySyntax(q)) {
    const needle = q.toLowerCase();
    return rows.filter((r) =>
      Object.values(r).some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(needle))
    );
  }

  const aliases = buildColumnAliasMap(columns);
  const orBranches = q.split("||").map((b) => b.trim()).filter(Boolean);
  return rows.filter((row) =>
    orBranches.some((branch) => {
      const andAtoms = branch.split("&&").map((a) => a.trim()).filter(Boolean);
      return andAtoms.every((atom) => evalSingleAtom(row, atom, aliases));
    })
  );
}
