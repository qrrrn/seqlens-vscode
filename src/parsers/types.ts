export type BioFormat = "fasta" | "fastq" | "vcf" | "bed" | "gff" | "sam";

export interface SummaryMetric {
  label: string;
  value: string;
  sub?: string;
}

export interface ChartBar {
  label: string;
  value: number;
}

export interface ColumnDef {
  key: string;
  label: string;
  numeric?: boolean;
  mono?: boolean;
}

export type TableRow = Record<string, string | number | null>;

export interface ParseOptions {
  /** Maximum rows kept in memory for interactive table viewing. */
  rowLimit: number;
  /** Maximum records scanned for streaming QC statistics. */
  qcLimit: number;
  /** Optional explicit format override. */
  format?: BioFormat;
}

export interface ParsedFileReport {
  filePath: string;
  fileName: string;
  format: BioFormat;
  isGzipped: boolean;
  isBgzf?: boolean;
  isProtein?: boolean;
  fileSizeBytes: number;
  totalScannedRecords: number;
  truncatedRows: boolean;
  truncatedQc: boolean;
  elapsedMs: number;
  headerMeta: Record<string, string>;
  metrics: SummaryMetric[];
  columns: ColumnDef[];
  rows: TableRow[];
  /** Primary chart (e.g., per-base Phred quality, length buckets, or chrom distribution). */
  primaryChart?: {
    title: string;
    subtitle: string;
    kind: "line" | "bar";
    points: ChartBar[];
  };
  /** Secondary chart (e.g., FILTER / feature type / FLAG breakdown). */
  secondaryChart?: {
    title: string;
    subtitle: string;
    kind: "bar";
    points: ChartBar[];
  };
  warnings: string[];
}
