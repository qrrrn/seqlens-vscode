# Publish & Update Guide — SeqLens (`seqlens-tools.seqlens-genomics`)

## Configured Production IDs
- **VS Code Marketplace Publisher ID:** `seqlens-tools`
- **Polar.sh Organization ID:** `09a2d753-04fb-4b9b-ab66-62e61ee00a0d` (`seqlens-tools`)
- **Polar.sh Checkout Link:** `https://buy.polar.sh/polar_cl_1gz9tG4be7ehHgAmPwjwqmz6ddwCOJawHNemO1h71nI`
- **Marketplace URL:** `https://marketplace.visualstudio.com/items?itemName=seqlens-tools.seqlens-genomics`

## Updating to a New Version (e.g. `1.1.0`)
1. Run full verification & build:
   ```bash
   cd /home/q/projects/personal/seqlens-vscode
   npm run check && npm run package
   ```
2. Open [marketplace.visualstudio.com/manage/publishers/seqlens-tools](https://marketplace.visualstudio.com/manage/publishers/seqlens-tools).
3. Click **`…` → `Update`** next to `SeqLens Genomics Inspector` and upload `seqlens-genomics-1.1.0.vsix`.
4. *(Optional)* Upload the exact same `.vsix` to [open-vsx.org](https://open-vsx.org/) so Cursor, Windsurf, and VSCodium users can install it too.
