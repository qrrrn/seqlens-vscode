# SeqLens — FASTA, FASTQ, VCF, BED, GFF3 & SAM Inspector (`.gz` Ready)

A fast, **100% local-first bioinformatics workbench** for VS Code and **Remote-SSH HPC clusters**.
Open huge `.fastq.gz`, `.vcf.gz`, `.fasta.gz`, `.bed.gz`, `.gff3.gz`, `.gtf.gz`, and `.sam` files directly in VS Code with **zero cloud upload**, **O(1) streaming memory**, syntax highlighting, and interactive QC charts.

> Built as a modern, actively maintained replacement for legacy syntax-only tools — with full `.gz` streaming and instant visual QC.

## Supported Formats (Plain & `.gz` / `.bgz`)
| Format | Extensions | Syntax Highlighting | Streaming QC & Visual Inspector |
| :--- | :--- | :---: | :--- |
| **FASTA** | `.fasta`, `.fa`, `.fna`, `.faa` (+ `.gz`) | Yes | N50 / L50, GC%, min/median/max length, length histogram, DNA/protein detection |
| **FASTQ** | `.fastq`, `.fq` (+ `.gz`) | Yes | Phred+33 mean Q, Q20% & Q30% rates, per-base quality SVG curve, GC% |
| **VCF** | `.vcf`, `.vcf.gz` | Yes | `##` metadata, sample list, Ts/Tv ratio, SNP vs Indel, `FILTER` breakdown, parsed `DP` & `AF` |
| **BED** | `.bed`, `.narrowPeak`, `.broadPeak` (+ `.gz`) | Yes | Total span, interval length stats, chromosome & strand distribution |
| **GFF3 / GTF** | `.gff`, `.gff3`, `.gtf` (+ `.gz`) | Yes | Feature type breakdown (`gene`, `exon`, `CDS`), extracted `gene_name` / `ID` |
| **SAM** | `.sam`, `.sam.gz` | Yes | `@SQ` references, mapped/unmapped/paired/duplicate FLAG breakdown, mean MAPQ |

## Free vs. SeqLens Pro (€29 One-Time Lifetime License)
- **Free (forever):**
  - Syntax highlighting for all 6 formats
  - Instant `.gz` Custom Editor & streaming preview (up to 200 records)
  - Summary KPI cards, inline SVG QC charts, text search, and column sorting
- **SeqLens Pro (€29 one-time, no subscription):**
  - **Deep Streaming Scan:** up to 50,000 table rows & 250,000-record streaming QC stats in constant memory
  - **Multi-Condition Query Bar:** e.g. `qual>=30 && filter==PASS && dp>=20` or `meanQ>=30 && length>=100`
  - **One-Click Local Exports:** filtered **TSV**, **JSON**, and standalone **Publication-Ready HTML QC Reports**
  - **Sequence Utilities:** instant Reverse-Complement & Frame-1 DNA translation
  - **14-Day Offline Grace Window:** works seamlessly on air-gapped or flaky HPC Remote-SSH clusters

## Privacy Guarantee (HIPAA / GDPR Safe)
All parsing, filtering, charting, and exporting runs **100% locally** inside your VS Code or Remote-SSH host. No biological sequences, patient VCFs, or filenames ever leave your machine. Only Pro license key activation/validation communicates with `api.polar.sh`.

## Usage
1. Click any `.fastq.gz`, `.vcf.gz`, `.fasta.gz`, `.bed.gz`, `.gff3.gz`, `.gtf.gz`, or `.sam.gz` file in the Explorer to open the streaming Inspector directly.
2. For plain-text genomics files, click the **Microscope** icon in the editor title bar or run **`SeqLens: Open Genomics Inspector`** from the Command Palette.
3. To unlock Pro, run **`SeqLens: Activate Pro License Key`** and paste your Polar.sh license key.
