import * as vscode from "vscode";
import os from "node:os";
import path from "node:path";
import { parseBioFile, reverseComplement, translateSixFrames } from "./parsers/bioParsers.js";
import { extractFullSequenceById } from "./parsers/streamReader.js";
import { exportRowsToDelimited, exportRowsToJson, exportStandaloneHtmlReport } from "./parsers/exporter.js";
import type { ParsedFileReport, TableRow } from "./parsers/types.js";
import { PolarLicenseManager } from "./licensing/polarLicense.js";
import { renderErrorWebviewHtml, renderInspectorWebviewHtml } from "./webview/inspectorHtml.js";

const DEFAULT_CHECKOUT_URL = "https://buy.polar.sh/polar_cl_1gz9tG4be7ehHgAmPwjwqmz6ddwCOJawHNemO1h71nI";

interface TrackedPanel {
  webview: vscode.Webview;
  fileUri: vscode.Uri;
  stateRef: { report: ParsedFileReport; isPro: boolean };
}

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

async function promptProUpgrade(featureName: string): Promise<void> {
  const action = await vscode.window.showInformationMessage(
    `${featureName} requires SeqLens Pro (€29 one-time lifetime license, 100% local & Remote-SSH ready).`,
    "Get SeqLens Pro",
    "Activate License Key"
  );
  if (action === "Get SeqLens Pro") {
    await vscode.env.openExternal(vscode.Uri.parse(DEFAULT_CHECKOUT_URL));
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

  const rowLimit = isPro ? (deepScan ? Math.max(proRowLimit, 50000) : proRowLimit) : freeLimit;
  const qcLimit = isPro ? (deepScan ? 250000 : 50000) : freeLimit;

  const report = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `SeqLens: scanning ${path.basename(fileUri.fsPath)}` },
    () => parseBioFile(fileUri.fsPath, { rowLimit, qcLimit })
  );
  webview.html = renderInspectorWebviewHtml({ report, isPro });
  return { report, isPro };
}

function wrapFastaLine(seq: string, width = 80): string {
  const chunks: string[] = [];
  for (let i = 0; i < seq.length; i += width) {
    chunks.push(seq.slice(i, i + width));
  }
  return chunks.join("\n");
}

function attachWebviewHandlers(
  webview: vscode.Webview,
  fileUri: vscode.Uri,
  licenseManager: PolarLicenseManager,
  stateRef: { report: ParsedFileReport; isPro: boolean }
): vscode.Disposable {
  return webview.onDidReceiveMessage(
    async (msg: { type?: string; format?: string; rows?: TableRow[]; recordId?: string }) => {
      if (!msg || typeof msg.type !== "string") return;
      try {
        if (msg.type === "openCheckout") {
          await vscode.env.openExternal(vscode.Uri.parse(DEFAULT_CHECKOUT_URL));
          return;
        }

        if (msg.type === "activateLicense") {
          await vscode.commands.executeCommand("seqlens.activateLicense");
          return;
        }

        if (msg.type === "deepScan") {
          if (!stateRef.isPro) {
            await promptProUpgrade("Deep Streaming Scan (50k rows / 250k QC)");
            return;
          }
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `SeqLens: Deep-scanning ${path.basename(fileUri.fsPath)}…`,
            },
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
            await promptProUpgrade("Full-Sequence Reverse-Complement & 6-Frame Translation");
            return;
          }
          if (stateRef.report.isProtein) {
            vscode.window.showWarningMessage("Reverse-complement is only available for nucleotide (DNA/RNA) sequences.");
            return;
          }
          const fmt = stateRef.report.format;
          if (fmt !== "fasta" && fmt !== "fastq") return;
          const recordId = String(msg.recordId || "").trim();
          if (!recordId) {
            vscode.window.showWarningMessage("Select a sequence row first.");
            return;
          }
          const extracted = await extractFullSequenceById(fileUri.fsPath, fmt, recordId, 2_000_000);
          if (!extracted || !extracted.sequence) {
            vscode.window.showWarningMessage(`Could not locate full sequence for '${recordId}'.`);
            return;
          }
          const rc = reverseComplement(extracted.sequence);
          const frames = translateSixFrames(extracted.sequence);
          const truncNote = extracted.truncated
            ? ` (truncated to 2,000,000 bp of ${extracted.fullLength.toLocaleString("en-US")} bp)`
            : ` (${extracted.fullLength.toLocaleString("en-US")} bp)`;
          const sections = [
            `>${extracted.id}_reverse_complement${truncNote}\n${wrapFastaLine(rc)}`,
            ...frames.map(
              (f) => `>${extracted.id}_translation_frame_${f.label}${truncNote}\n${wrapFastaLine(f.sequence)}`
            ),
          ];
          const doc = await vscode.workspace.openTextDocument({
            language: "fasta",
            content: sections.join("\n\n") + "\n",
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
          const defaultUri = vscode.Uri.joinPath(
            vscode.Uri.file(path.dirname(fileUri.fsPath)),
            `${path.basename(fileUri.fsPath)}.seqlens.${ext}`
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

          await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf-8"));
          vscode.window.showInformationMessage(
            `SeqLens exported ${rows.length.toLocaleString("en-US")} rows to ${path.basename(target.fsPath)}.`
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`SeqLens action failed: ${message}`);
      }
    }
  );
}

class GzGenomicsCustomEditor implements vscode.CustomReadonlyEditorProvider {
  constructor(
    private readonly licenseManager: PolarLicenseManager,
    private readonly trackedPanels: Set<TrackedPanel>
  ) {}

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
      const tracked: TrackedPanel = { webview: webviewPanel.webview, fileUri: document.uri, stateRef };
      this.trackedPanels.add(tracked);
      const sub = attachWebviewHandlers(webviewPanel.webview, document.uri, this.licenseManager, stateRef);
      webviewPanel.onDidDispose(() => {
        this.trackedPanels.delete(tracked);
        sub.dispose();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      webviewPanel.webview.html = renderErrorWebviewHtml("SeqLens could not open file", msg);
    }
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const licenseManager = createLicenseManager(context);
  const trackedPanels = new Set<TrackedPanel>();

  const refreshOpenPanels = async () => {
    for (const p of trackedPanels) {
      try {
        const updated = await renderIntoWebview(p.webview, p.fileUri, licenseManager);
        p.stateRef.report = updated.report;
        p.stateRef.isPro = updated.isPro;
      } catch {
        // Ignore panels whose backing file was moved/deleted
      }
    }
  };

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      "seqlens.gzInspector",
      new GzGenomicsCustomEditor(licenseManager, trackedPanels),
      { supportsMultipleEditorsPerDocument: false }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("seqlens.openInspector", async (uri?: vscode.Uri) => {
      const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!targetUri || (targetUri.scheme !== "file" && targetUri.scheme !== "vscode-remote")) {
        vscode.window.showWarningMessage(
          "SeqLens: Open a saved local or Remote-SSH FASTA, FASTQ, VCF, BED, GFF3, or SAM file first."
        );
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
        const tracked: TrackedPanel = { webview: panel.webview, fileUri: targetUri, stateRef };
        trackedPanels.add(tracked);
        const sub = attachWebviewHandlers(panel.webview, targetUri, licenseManager, stateRef);
        panel.onDidDispose(() => {
          trackedPanels.delete(tracked);
          sub.dispose();
        });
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
      const res = await licenseManager.activate(key, `VS Code (${process.platform}, ${os.hostname()})`);
      if (res.isPro) {
        vscode.window.showInformationMessage(res.message);
        await refreshOpenPanels();
      } else {
        vscode.window.showErrorMessage(res.message);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("seqlens.deactivateLicense", async () => {
      const { remoteDeactivated } = await licenseManager.deactivate();
      await refreshOpenPanels();
      if (remoteDeactivated) {
        vscode.window.showInformationMessage("SeqLens Pro license deactivated on this machine.");
      } else {
        vscode.window.showWarningMessage(
          "Local key removed, but Polar.sh could not be reached offline. Deactivate this device in your Polar Customer Portal to free the activation slot."
        );
      }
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
