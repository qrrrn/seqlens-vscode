import * as vscode from "vscode";
import fs from "node:fs/promises";
import path from "node:path";
import { parseBioFile, reverseComplement, translateDna } from "./parsers/bioParsers.js";
import { exportRowsToDelimited, exportRowsToJson, exportStandaloneHtmlReport } from "./parsers/exporter.js";
import type { ParsedFileReport, TableRow } from "./parsers/types.js";
import { PolarLicenseManager } from "./licensing/polarLicense.js";
import { renderInspectorWebviewHtml } from "./webview/inspectorHtml.js";

function createLicenseManager(context: vscode.ExtensionContext): PolarLicenseManager {
  return new PolarLicenseManager({
    machineId: vscode.env.machineId,
    storage: {
      getSecret: async (k) => context.secrets.get(k),
      setSecret: async (k, v) => context.secrets.store(k, v),
      deleteSecret: async (k) => context.secrets.delete(k),
      getState: <T>(k: string) => context.globalState.get<T>(k),
      setState: async <T>(k: string, v: T | undefined) => context.globalState.update(k, v),
    },
  });
}

function getCheckoutUrl(): string {
  return (
    vscode.workspace.getConfiguration("seqlens").get<string>("checkoutUrl") ||
    "https://buy.polar.sh/polar_cl_1gz9tG4be7ehHgAmPwjwqmz6ddwCOJawHNemO1h71nI"
  );
}

async function promptProUpgrade(featureName: string): Promise<void> {
  const action = await vscode.window.showInformationMessage(
    `${featureName} requires SeqLens Pro (€29 one-time lifetime license, 100% local & Remote-SSH ready).`,
    "Get SeqLens Pro",
    "Activate License Key"
  );
  if (action === "Get SeqLens Pro") {
    await vscode.env.openExternal(vscode.Uri.parse(getCheckoutUrl()));
  } else if (action === "Activate License Key") {
    await vscode.commands.executeCommand("seqlens.activateLicense");
  }
}

async function renderIntoWebview(
  webview: vscode.Webview,
  fileUri: vscode.Uri,
  licenseManager: PolarLicenseManager,
  deepScan = false
): Promise<{ report: ParsedFileReport; isPro: boolean }> {
  const lic = await licenseManager.validate();
  const isPro = lic.isPro;
  const cfg = vscode.workspace.getConfiguration("seqlens");
  const freeLimit = Math.min(200, Math.max(50, cfg.get<number>("freeRecordLimit") || 200));
  const proRowLimit = Math.min(50000, Math.max(200, cfg.get<number>("proRecordLimit") || 5000));

  const rowLimit = isPro ? (deepScan ? Math.max(proRowLimit, 20000) : proRowLimit) : freeLimit;
  const qcLimit = isPro ? (deepScan ? 250000 : 50000) : freeLimit;

  const report = await parseBioFile(fileUri.fsPath, { rowLimit, qcLimit });
  webview.html = renderInspectorWebviewHtml({
    report,
    isPro,
    checkoutUrl: getCheckoutUrl(),
  });
  return { report, isPro };
}

function attachWebviewHandlers(
  webview: vscode.Webview,
  fileUri: vscode.Uri,
  licenseManager: PolarLicenseManager,
  stateRef: { report: ParsedFileReport; isPro: boolean }
): vscode.Disposable {
  return webview.onDidReceiveMessage(async (msg: { type?: string; format?: string; rows?: TableRow[]; url?: string; seq?: string }) => {
    if (!msg || typeof msg.type !== "string") return;

    if (msg.type === "openCheckout") {
      await vscode.env.openExternal(vscode.Uri.parse(msg.url || getCheckoutUrl()));
      return;
    }

    if (msg.type === "activateLicense") {
      await vscode.commands.executeCommand("seqlens.activateLicense");
      const updated = await renderIntoWebview(webview, fileUri, licenseManager);
      stateRef.report = updated.report;
      stateRef.isPro = updated.isPro;
      return;
    }

    if (msg.type === "deepScan") {
      if (!stateRef.isPro) {
        await promptProUpgrade("Deep Streaming Scan (50k+ records)");
        return;
      }
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `SeqLens: Deep-scanning ${path.basename(fileUri.fsPath)}…` },
        async () => {
          const updated = await renderIntoWebview(webview, fileUri, licenseManager, true);
          stateRef.report = updated.report;
          stateRef.isPro = updated.isPro;
        }
      );
      return;
    }

    if (msg.type === "revcomp") {
      if (!stateRef.isPro) {
        await promptProUpgrade("Sequence Reverse-Complement & Translation");
        return;
      }
      const seq = String(msg.seq || "").trim();
      if (!seq) {
        vscode.window.showWarningMessage("No sequence available in the first filtered row.");
        return;
      }
      const rc = reverseComplement(seq);
      const aa = translateDna(seq, 0);
      const doc = await vscode.workspace.openTextDocument({
        language: "fasta",
        content: `>reverse_complement\n${rc}\n>translation_frame_1\n${aa}\n`,
      });
      await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
      return;
    }

    if (msg.type === "export") {
      if (!stateRef.isPro) {
        await promptProUpgrade("Filtered Export & HTML QC Reports");
        return;
      }
      const rows = Array.isArray(msg.rows) ? msg.rows : stateRef.report.rows;
      const fmt = msg.format || "tsv";
      const ext = fmt === "html" ? "html" : fmt === "json" ? "json" : "tsv";
      const defaultUri = vscode.Uri.file(
        path.join(path.dirname(fileUri.fsPath), `${path.basename(fileUri.fsPath)}.seqlens.${ext}`)
      );
      const target = await vscode.window.showSaveDialog({
        defaultUri,
        filters:
          fmt === "html"
            ? { "HTML Report": ["html"] }
            : fmt === "json"
              ? { JSON: ["json"] }
              : { TSV: ["tsv", "txt"] },
      });
      if (!target) return;

      const content =
        fmt === "html"
          ? exportStandaloneHtmlReport(stateRef.report, rows)
          : fmt === "json"
            ? exportRowsToJson(stateRef.report, rows)
            : exportRowsToDelimited(stateRef.report.columns, rows, "\t");

      await fs.writeFile(target.fsPath, content, "utf-8");
      vscode.window.showInformationMessage(`SeqLens exported ${rows.length} rows to ${path.basename(target.fsPath)}.`);
    }
  });
}

class GzGenomicsCustomEditor implements vscode.CustomReadonlyEditorProvider {
  constructor(private readonly licenseManager: PolarLicenseManager) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => {} };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    webviewPanel.webview.options = { enableScripts: true };
    try {
      const stateRef = await renderIntoWebview(webviewPanel.webview, document.uri, this.licenseManager);
      const sub = attachWebviewHandlers(webviewPanel.webview, document.uri, this.licenseManager, stateRef);
      webviewPanel.onDidDispose(() => sub.dispose());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      webviewPanel.webview.html = `<body style="font-family:sans-serif;padding:24px;"><h2>SeqLens could not open file</h2><p>${msg}</p></body>`;
    }
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const licenseManager = createLicenseManager(context);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      "seqlens.gzInspector",
      new GzGenomicsCustomEditor(licenseManager),
      { supportsMultipleEditorsPerDocument: false }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("seqlens.openInspector", async (uri?: vscode.Uri) => {
      const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!targetUri || targetUri.scheme !== "file") {
        vscode.window.showWarningMessage("SeqLens: Open a local or Remote-SSH FASTA, FASTQ, VCF, BED, GFF3, or SAM file first.");
        return;
      }
      const panel = vscode.window.createWebviewPanel(
        "seqlens.inspector",
        `SeqLens: ${path.basename(targetUri.fsPath)}`,
        vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true }
      );
      try {
        const stateRef = await renderIntoWebview(panel.webview, targetUri, licenseManager);
        const sub = attachWebviewHandlers(panel.webview, targetUri, licenseManager, stateRef);
        panel.onDidDispose(() => sub.dispose());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`SeqLens failed to parse file: ${msg}`);
        panel.dispose();
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("seqlens.activateLicense", async () => {
      const key = await vscode.window.showInputBox({
        prompt: "Enter your SeqLens Pro license key from Polar.sh",
        placeHolder: "SEQLENS-XXXX-XXXX-XXXX",
        password: true,
        ignoreFocusOut: true,
      });
      if (!key) return;
      const res = await licenseManager.activate(key, `VS Code (${process.platform})`);
      if (res.isPro) {
        vscode.window.showInformationMessage(res.message);
      } else {
        vscode.window.showErrorMessage(res.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("seqlens.deactivateLicense", async () => {
      await licenseManager.deactivate();
      vscode.window.showInformationMessage("SeqLens Pro license removed from this machine.");
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("seqlens.licenseStatus", async () => {
      const res = await licenseManager.validate(true);
      vscode.window.showInformationMessage(
        `SeqLens Status: ${res.isPro ? "PRO" : "FREE"} (${res.message}) — 100% local parsing, zero telemetry.`
      );
    })
  );
}

export function deactivate(): void {}
