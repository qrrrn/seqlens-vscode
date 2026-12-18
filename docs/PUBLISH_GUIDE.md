# 15-Minute Publish Guide — SeqLens (VS Code Marketplace + Polar.sh)

Everything technical (TypeScript source, 6 syntax grammars, streaming `.gz` parsers, Polar.sh license client, tests, icon, landing page, and `.vsix` build) is ready locally in `/home/q/projects/personal/seqlens-vscode/`.

## 1. Set Up Polar.sh Product (~5 Minutes, Zero Server Needed)
1. Sign up at [polar.sh](https://polar.sh/) and connect Stripe payouts (Polar acts as **Merchant of Record** — it handles global VAT/Sales Tax and sends you B2B payouts).
2. Copy your **Organization ID** from **Polar Dashboard → Settings → Identifiers**.
3. Create a one-time product:
   - **Name:** `SeqLens Pro — Lifetime License`
   - **Price:** `€29` (one-time)
   - **Benefit:** Add **License Keys** benefit (Prefix: `SEQLENS`, Activation limit: `3` devices, Expiration: Never).
4. Copy your **Checkout URL** (e.g. `https://buy.polar.sh/...`).
5. Paste the Organization ID into `src/licensing/polarLicense.ts` (`DEFAULT_POLAR_ORG_ID`) and the Checkout URL into `package.json` (`seqlens.checkoutUrl`) and `landing/index.html`.
6. Rebuild the `.vsix`: `npm run check && npm run package`.

## 2. Publish to VS Code Marketplace (~5 Minutes)
1. Create a free publisher at [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage) (uses a Microsoft account + Azure DevOps Personal Access Token with **Marketplace → Manage** scope).
2. Update `"publisher"` in `package.json` to your chosen publisher ID.
3. Publish in one command:
   ```bash
   cd /home/q/projects/personal/seqlens-vscode
   npx vsce login <your-publisher-id>
   npx vsce publish
   ```
   *(Optional: also publish the exact same `.vsix` to [open-vsx.org](https://open-vsx.org/) so Cursor, Windsurf, and VSCodium users find it too!)*

## 3. Host the Landing Page for Free (~3 Minutes)
- Push `landing/index.html` (after filling in your § 5 DDG Impressum details) to **GitHub Pages** or **Cloudflare Pages** (€0/month).

## 4. Initial Discovery (1–2 Honest Posts, ~10 Minutes)
- Post a short, non-spammy demo ("I built a local-first `.fastq.gz` / `.vcf.gz` inspector for VS Code Remote-SSH because bioSyntax hasn't been updated since 2021 — Free core + optional one-time Pro") in `r/bioinformatics` and `r/vscode`.
- No ongoing work required after that: Free Marketplace installs drive organic Pro conversions passively.
