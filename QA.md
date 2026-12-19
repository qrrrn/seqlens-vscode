# QA — SeqLens Genomics Inspector

Deep re-review 2026-12-19 (base v1.2.3). Acceptance: `npx tsx scripts/acceptance.mts` generates 29 realistic
files with known ground truth (FASTQ Phred+33/+64/Solexa, HiFi, ONT, NovaSeq-binned, AVITI, CRLF, gzip, BGZF,
truncated gzip/BGZF/plain, 60k-read Free vs Pro limits, misnamed .gz; trio/BGZF/gVCF/empty VCF; FASTA assembly,
soft-masked gz, protein; BED6, bedGraph, narrowPeak.gz; GFF3 with ##FASTA, GTF.gz; SAM flags/MAPQ 255) and
checks every metric against it. Polar config verified via API: Pro benefit 3 activations, Lab 15, no expiry.

## Acceptance run (round 1)
| # | Case | File | Records | Rows | ms | Result |
|---|---|---|---|---|---|---|
| 1 | Illumina 150bp Phred+33 | `illumina.fastq` | 1000 | 1000 | 33 | ok |
| 2 | Illumina gzip | `illumina.fastq.gz` | 1000 | 1000 | 21 | ok |
| 3 | Illumina BGZF | `illumina.fq.bgz` | 1000 | 1000 | 18 | ok |
| 4 | Legacy Illumina 1.5 Phred+64 | `legacy64.fastq` | 500 | 500 | 5 | ok |
| 5 | Solexa (ASCII 59+) | `solexa.fq` | 300 | 300 | 2 | ok |
| 6 | PacBio HiFi Q26-93 | `hifi.fastq.gz` | 60 | 60 | 38 | ok |
| 7 | ONT 0.5-40kb Q3-27 | `ont.fastq` | 80 | 80 | 58 | ok |
| 8 | NovaSeq binned (Q25/Q37 only) | `novaseq.fastq` | 400 | 400 | 5 | ok |
| 9 | Element AVITI raw Q5-54 | `aviti.fastq` | 400 | 400 | 4 | ok |
| 10 | CRLF FASTQ | `crlf.fastq` | 100 | 100 | 2 | ok |
| 11 | Plain FASTQ cut mid-record | `cut.fastq` | 156 | 156 | 2 | ok |
| 12 | Truncated gzip (Pro) | `trunc.fastq.gz` | - | - | - | ok (error: unexpected end of file) |
| 13 | BGZF without EOF block | `noeof.fastq.bgz` | 1000 | 1000 | 11 | ok |
| 14 | 60k reads, Free limits | `big_free.fastq` | 200 | 200 | 2 | ok |
| 15 | 60k reads, Pro limits | `big_pro.fastq` | 50000 | 5000 | 185 | ok |
| 16 | Plain text named .fastq.gz | `notgz.fastq.gz` | 1000 | 1000 | 9 | ok |
| 17 | VCF trio multi-sample | `trio.vcf` | 7 | 7 | 2 | ok |
| 18 | VCF trio BGZF | `trio.vcf.gz` | 7 | 7 | 1 | ok |
| 19 | gVCF NON_REF / SV / * | `sample.g.vcf` | 4 | 4 | 1 | ok |
| 20 | Empty VCF | `empty.vcf` | 0 | 0 | 0 | ok |
| 21 | Assembly FASTA N50 | `asm.fasta` | 5 | 5 | 3 | ok |
| 22 | FASTA gzip soft-masked + N | `asm.fa.gz` | 2 | 2 | 1 | ok |
| 23 | Protein FASTA | `prot.faa` | 1 | 1 | 1 | ok |
| 24 | BED6 | `peaks.bed` | 3 | 3 | 1 | ok |
| 25 | bedGraph | `cov.bedgraph` | 2 | 2 | 1 | ok |
| 26 | narrowPeak gzip | `x.narrowPeak.gz` | 1 | 1 | 0 | ok |
| 27 | GFF3 Prokka with ##FASTA | `prokka.gff3` | 2 | 2 | 1 | ok |
| 28 | GTF Ensembl | `genes.gtf.gz` | 1 | 1 | 1 | ok |
| 29 | SAM flags / MAPQ 255 | `aln.sam` | 6 | 6 | 1 | ok |
| 30 | RevComp extraction (HiFi read3, gz) | `hifi.fastq.gz` | 1 | - | - | ok |

## Round 1 — parser correctness + license gating
`npm run check`: 14 → 18 tests pass. Acceptance: 30/30 ok. Independent review (fresh agent), 8 reproduced findings:

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | important | Proxy/WAF 403 or 422 on `/validate` cached the key as revoked → paying user loses Pro until manual re-check | Only 404 / `status != granted` revoke; other codes use the 14-day grace (test) |
| 2 | important | "air-gapped" / "100% offline-friendly" claims, but Pro needs a check every 14 days | Text: "offline for up to 14 days between license checks" |
| 3 | important | Free teaser promised "query whole files"; README promised 250k/50k by default | Text fixed; filter scope under Known limitations |
| 4 | important | VCF GT/DP/AF from the first sample only, README said per-/multi-sample | Column labelled `GT (<sample>)`, README fixed (test) |
| 5 | important | BED/bedGraph/narrowPeak region filter off by one at the 0-based start (tiled bins matched twice) | Removed the duplicated webview filter; webview now injects the single tested `rowMatchesQuery` with the BED fix (tests) |
| 6 | nit | Exactly `qcLimit` records flagged as truncated | — |
| 7 | nit | Ts/Tv skips multi-allelic SNPs (bcftools counts each ALT) | Known limitations |
| 8 | nit | Any 403 on `/activate` reported as "Activation limit reached" | Message only on `limit` detail (test) |

Own finding (nit): Phred+33 short reads with all bases ≥ Q26 and some > Q41 in the first 200 reads (filtered AVITI) are read as Phred+64 → Known limitations.

## Round 2 — robustness (huge/truncated/malformed files, memory, Remote-SSH)
`npm run check`: 20 tests pass. Acceptance: 30/30 ok. Independent review, 7 reproduced findings:

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | important | Line > ~512 MiB (misnamed BAM/binary, giant unwrapped chromosome): readline throws an uncatchable RangeError, parse never settles | readline replaced by own splitter over `stream.pipeline`; > 256 MiB line → normal error (300 MB binary: error after 0.9 s; test) |
| 2 | important | DROP firewall: every file open waited 6 s for up to 14 days once the cache was > 24 h old | After a failed check, no retry for 15 min (grace limit unchanged; test) |
| 3 | important | Chromosome-scale FASTA ~24 MB/s, no progress indicator | Char-class table (250 Mb line 8.4 s → 3.8 s); status-bar progress during scans |
| 4 | nit | 24 KB long-read CIGARs bloat the webview payload (115 MB at 5k rows) | CIGAR truncated to 120 chars like INFO |
| 5 | nit | Rejecting SecretStorage makes `validate` throw | — (mock only) |
| 6 | nit | 200 response with HTML body on `/activate` → raw SyntaxError | — |
| 7 | nit | Revcomp on duplicate FASTA IDs extracts the first record | — |

Checked clean: early stop on 2 GB .gz reads 0.1 MB; no fd leaks after 300 failed parses; Deep Scan 50k rows = 9 MB payload / 518 MB RSS; exports 50k rows < 0.2 s; odd input (CR-only, NUL, BOM, empty .gz, concatenated members, BGZF CRC error) handled.

## Round 3 — regressions from round 1–2 fixes
`npm run check`: 21 tests pass. Independent review compared old vs new code (136 MB line-hash equivalence of
`streamLines`, 37,664 random filter queries vs the old filter: 0 diffs, FASTA counts identical on ASCII, webview
script runs from default/keep-names/minified bundles, license grace stays bounded at 14 days).

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | important | `landing/index.html` still claimed air-gapped use | Same wording as README |
| 2 | important | README privacy text omitted periodic license checks and the hostname activation label | Text states both |
| 3 | nit | Classic-Mac CR-only files no longer split (regression of the readline removal) | Split on lone `\r` too (test) |
| 4 | nit | Non-ASCII letters (ı, ſ) no longer counted as protein-only | — |
| 5 | nit | "constant memory" vs unwrapped-line caveat | Caveat in Known limitations |

Stop: round 3 left only text findings (fixed) and nits; task cap of 3 rounds reached.

## Acceptance run (final, after all fixes)
| # | Case | File | Records | Rows | ms | Result |
|---|---|---|---|---|---|---|
| 1 | Illumina 150bp Phred+33 | `illumina.fastq` | 1000 | 1000 | 35 | ok |
| 2 | Illumina gzip | `illumina.fastq.gz` | 1000 | 1000 | 22 | ok |
| 3 | Illumina BGZF | `illumina.fq.bgz` | 1000 | 1000 | 10 | ok |
| 4 | Legacy Illumina 1.5 Phred+64 | `legacy64.fastq` | 500 | 500 | 13 | ok |
| 5 | Solexa (ASCII 59+) | `solexa.fq` | 300 | 300 | 2 | ok |
| 6 | PacBio HiFi Q26-93 | `hifi.fastq.gz` | 60 | 60 | 40 | ok |
| 7 | ONT 0.5-40kb Q3-27 | `ont.fastq` | 80 | 80 | 66 | ok |
| 8 | NovaSeq binned (Q25/Q37 only) | `novaseq.fastq` | 400 | 400 | 4 | ok |
| 9 | Element AVITI raw Q5-54 | `aviti.fastq` | 400 | 400 | 5 | ok |
| 10 | CRLF FASTQ | `crlf.fastq` | 100 | 100 | 2 | ok |
| 11 | Plain FASTQ cut mid-record | `cut.fastq` | 156 | 156 | 2 | ok |
| 12 | Truncated gzip (Pro) | `trunc.fastq.gz` | - | - | - | ok (error: unexpected end of file) |
| 13 | BGZF without EOF block | `noeof.fastq.bgz` | 1000 | 1000 | 10 | ok |
| 14 | 60k reads, Free limits | `big_free.fastq` | 200 | 200 | 5 | ok |
| 15 | 60k reads, Pro limits | `big_pro.fastq` | 50000 | 5000 | 142 | ok |
| 16 | Plain text named .fastq.gz | `notgz.fastq.gz` | 1000 | 1000 | 9 | ok |
| 17 | VCF trio multi-sample | `trio.vcf` | 7 | 7 | 1 | ok |
| 18 | VCF trio BGZF | `trio.vcf.gz` | 7 | 7 | 1 | ok |
| 19 | gVCF NON_REF / SV / * | `sample.g.vcf` | 4 | 4 | 0 | ok |
| 20 | Empty VCF | `empty.vcf` | 0 | 0 | 0 | ok |
| 21 | Assembly FASTA N50 | `asm.fasta` | 5 | 5 | 2 | ok |
| 22 | FASTA gzip soft-masked + N | `asm.fa.gz` | 2 | 2 | 1 | ok |
| 23 | Protein FASTA | `prot.faa` | 1 | 1 | 1 | ok |
| 24 | BED6 | `peaks.bed` | 3 | 3 | 1 | ok |
| 25 | bedGraph | `cov.bedgraph` | 2 | 2 | 1 | ok |
| 26 | narrowPeak gzip | `x.narrowPeak.gz` | 1 | 1 | 1 | ok |
| 27 | GFF3 Prokka with ##FASTA | `prokka.gff3` | 2 | 2 | 1 | ok |
| 28 | GTF Ensembl | `genes.gtf.gz` | 1 | 1 | 1 | ok |
| 29 | SAM flags / MAPQ 255 | `aln.sam` | 6 | 6 | 1 | ok |
| 30 | RevComp extraction (HiFi read3, gz) | `hifi.fastq.gz` | 1 | - | - | ok |

## Release note
v1.2.4 tag failed CI before publishing: on Node 22 (the VS Code extension host's runtime) `pipeline()` replaced the
over-long-line error with a generic AbortError. Consumer errors are now kept and rethrown; tests + acceptance pass
on Node 22.24 and 26.14. Released as v1.2.5.
