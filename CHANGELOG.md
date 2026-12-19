# Changelog

## 1.3.1
- README: removed the legal notice (free, non-commercial project).

## 1.3.0
- Free and open source: every former Pro feature is included, no license key, no network requests.

## 1.2.6
- Also published on Open VSX (VSCodium, Cursor, Windsurf, Gitpod).

## 1.2.5
- Licenses stay active when a university proxy or firewall answers instead of Polar; offline, file opens no longer wait 6 s each.
- BED/bedGraph region filters no longer match the adjacent interval; VCF GT column names its sample.
- Huge or binary files fail with a clear error instead of hanging; chromosome-scale FASTA scans ~2x faster.

## 1.2.3
- Questions now go to the GitHub issue tracker, where they are answered fastest.

## 1.2.2
- Lab License (15 machines) and USD prices; legal notice in README.

## 1.2.1
- Public source repository, issue tracker and README screenshot.

## 1.2.0 — Long-read accuracy & Open VSX
- **Fix:** PacBio HiFi FASTQ (Phred+33, Q up to 93) was misdetected as legacy Phred+64, lowering every quality score by 31.
- **Free mode:** expression and region queries now show the real match count instead of an empty table.
- **Formats:** `.sam.bgz`, `.gff.bgz`, peak and FASTA-variant `.bgz` files open in the Inspector.
- **Licensing:** activated machines are labelled with their hostname in the Polar customer portal.
- Open VSX publishing step for Cursor, VSCodium, Positron and code-server (active once the token is set).

## 1.1.1 — Automated Trusted Publishing Pipeline
- Enabled OIDC Trusted Publishing via GitHub Actions for automated, tokenless Marketplace releases.

## 1.1.0 — Hardening & Production Bioinformatics Accuracy
- **Charts & CSP:** Replaced inline-style bars with pure SVG bar charts so strict Webview CSP renders accurate bar proportions across all themes; added SVG Phred Q20/Q30 line charts to standalone HTML QC reports.
- **Grammars:** Rewrote FASTQ TextMate grammar without variable-length lookbehinds (fixes VS Code Oniguruma highlighting), fixed BED strand & space-delimited highlighting, SAM CIGAR `=` highlighting, and VCF compound filters.
- **FASTA & Sequence Utilities:** Added row selection + streaming full-sequence extraction for Reverse-Complement & 6-frame DNA translation (with full IUPAC complement support and frame-preserving ambiguity translation); hid nucleotide tools for protein FASTA; fixed leading-space headers (`> chr1`), alignment gap handling, and IUPAC protein detection.
- **FASTQ:** Added Phred+33 vs legacy Phred+64/Solexa auto-detection, long-read (PacBio HiFi / ONT) normalized quality binning (>500 bp), and malformed-record warnings.
- **VCF / BED / GFF3 / SAM:** Fixed VCF spanning deletions (`*`), symbolic SVs, gVCF `<NON_REF>`, and `FORMAT`/sample `GT`/`DP`/`AF` extraction (DeepVariant/Mutect2/Strelka2); fixed GFF3 `##FASTA` termination and percent-decoding; added space-delimited BED & bedGraph support; excluded SAM `MAPQ=255` and secondary/supplementary hits from primary mapped/MAPQ metrics.
- **BGZF & Remote-SSH:** Added `"extensionKind": ["workspace"]`, `*.bgz` & peak custom-editor registrations, non-blocking async I/O, corrupt gzip error propagation, and trailing 28-byte BGZF EOF truncation warnings.
- **Filter, Pagination & Licensing:** Added case-insensitive column aliases (`QUAL>=30`, `RNAME==chr1`), genomic region syntax (`chr1:1000-50000`), `||`/`&&` logic, 250-row table pagination, sort indicators, 6s Polar.sh network timeouts, offline-deactivation warning, and live panel refresh on license activation.

## 1.0.0 — Initial Release
- Initial public release for FASTA, FASTQ, VCF, BED, GFF3/GTF, and SAM.
