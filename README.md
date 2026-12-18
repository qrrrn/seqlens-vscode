# SeqLens Genomics Inspector

**Open `.fastq.gz`, `.vcf.gz` and other sequencing files directly in VS Code — with QC charts, in seconds, without leaving your editor or your HPC session.**

- Click a `.fastq.gz` → per-base Phred curve, Q20/Q30 rates, GC% and read-length stats.
- Click a `.vcf.gz` → Ts/Tv ratio, SNP vs indel, `FILTER` breakdown, per-sample `GT`/`DP`/`AF`.
- Works over **Remote-SSH** on clusters: files are streamed in constant memory, nothing is uploaded.

**[Get SeqLens Pro — €29 / $29 one-time, no subscription →](https://buy.polar.sh/polar_cl_1gz9tG4be7ehHgAmPwjwqmz6ddwCOJawHNemO1h71nI)** · Whole lab? **[Lab License — €99 / $99 for 15 machines →](https://buy.polar.sh/polar_cl_dS2uiMr4FWS27Bqn9xCH9gBoFeB3ugxGzaEEC2NyEwl)**

![SeqLens QC report for a gzipped FASTQ: KPI cards, per-base Phred quality curve and read table](https://raw.githubusercontent.com/qrrrn/seqlens-vscode/main/media/screenshots/fastq-qc-report.png)

## Free vs. Pro

| | Free (forever) | **Pro — €29 one-time** |
| :--- | :---: | :---: |
| Syntax highlighting for FASTA, FASTQ, VCF, BED, GFF3/GTF, SAM | ✓ | ✓ |
| Open `.gz` / `.bgz` files with one click | ✓ | ✓ |
| QC summary cards & SVG charts | first 200 records | **250,000 records, constant memory** |
| Table preview, text search, sorting | 200 rows | **50,000 rows** |
| Expression queries: `qual>=30 && filter==PASS && dp>=20`, `meanQ>=30 && length>=100` | match count only | ✓ |
| Genomic region filter: `chr1:100000-200000` | match count only | ✓ |
| Export filtered rows to **TSV / JSON** | — | ✓ |
| Standalone **HTML QC report** (share with your PI or attach to a lab notebook) | — | ✓ |
| Reverse-complement & **6-frame translation** of any FASTA record | — | ✓ |
| 14-day offline grace period (air-gapped / flaky HPC nodes) | — | ✓ |

Activate with **`SeqLens: Activate Pro License Key`**; manage your activated machines in the Polar customer portal.

| License | Price (one-time) | Machines |
| :--- | :---: | :---: |
| [Pro](https://buy.polar.sh/polar_cl_1gz9tG4be7ehHgAmPwjwqmz6ddwCOJawHNemO1h71nI) | €29 / $29 | 3 |
| [Lab](https://buy.polar.sh/polar_cl_dS2uiMr4FWS27Bqn9xCH9gBoFeB3ugxGzaEEC2NyEwl) — one invoice for your group or core facility | €99 / $99 | 15 |

Polar.sh is the merchant of record and issues a VAT-compliant invoice, so purchases work with university and company credit cards.

## Supported Formats (plain, `.gz` and BGZF `.bgz`)

| Format | Extensions | Streaming QC |
| :--- | :--- | :--- |
| **FASTQ** | `.fastq`, `.fq` | Phred+33 / legacy Phred+64 auto-detect, per-base quality curve, Q20/Q30 %, GC%, long-read (PacBio HiFi, ONT) binning |
| **VCF** | `.vcf` | `##` metadata, samples, Ts/Tv, SNP/indel/MNP/SV, `FILTER`, `DP`/`AF`, multi-sample `GT` |
| **FASTA** | `.fasta`, `.fa`, `.fna`, `.ffn`, `.faa`, `.frn` | N50/L50, GC%, length histogram, DNA vs. protein detection |
| **BED** | `.bed`, `.bedgraph`, `.narrowPeak`, `.broadPeak` | total span, interval lengths, chromosome & strand distribution |
| **GFF3 / GTF** | `.gff`, `.gff3`, `.gtf` | feature types (`gene`, `exon`, `CDS`), `gene_name` / `ID` |
| **SAM** | `.sam` | `@SQ` references, mapped/unmapped/paired/duplicate FLAGs, mean MAPQ |

Truncated BGZF files (missing EOF block) and corrupt gzip streams are reported instead of silently showing partial data.

## Usage
1. Click any compressed genomics file (e.g. `.fastq.gz`, `.vcf.gz`) in the Explorer — the Inspector opens directly.
2. For plain-text files, click the **microscope** icon in the editor title bar or run **`SeqLens: Open Genomics Inspector`**.
3. Type a query into the filter bar, e.g. `QUAL>=30 && FILTER==PASS` or `chr1:100-500`.

## Privacy (GDPR / HIPAA friendly)
All parsing, charting and exporting runs **locally** in VS Code or on your Remote-SSH host. No sequences, variants or file names leave the machine. Only Pro license activation contacts `api.polar.sh`.

## Questions & feedback
Use the **Q&A** tab on the Marketplace page or [open an issue](https://github.com/qrrrn/seqlens-vscode/issues) — feature requests from real pipelines get prioritized.

