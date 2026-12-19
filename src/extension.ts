import * as vscode from "vscode";
import path from "node:path";
import { parseBioFile, reverseComplement, translateSixFrames } from "./parsers/bioParsers.js";
import { extractFullSequenceById } from "./parsers/streamReader.js";
import { exportRowsToDelimited, exportRowsToJson, exportStandaloneHtmlReport } from "./parsers/exporter.js";
import type { ParsedFileReport, TableRow } from "./parsers/types.js";
import { renderErrorWebviewHtml, renderInspectorWebviewHtml } from "./webview/inspectorHtml.js";

interface TrackedPanel {
  webview: vscode.Webview;
  fileUri: vscode.Uri;
  stateRef: { report: ParsedFileReport };
}

async function renderIntoWebview(
  webview: vscode.Webview,
  fileUri: vscode.Uri,
  deepScan = false
): Promise<{ report: ParsedFileReport }> {
  const cfg = vscode.workspace.getConfiguration("seqlens");
  const recordLimit = Math.min(50000, Math.max(200, cfg.get<number>("recordLimit") || 5000));
  const rowLimit = deepScan ? 50000 : recordLimit;
  const qcLimit = deepScan ? 250000 : 50000;

  const report = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `SeqLens: scanning ${path.basename(fileUri.fsPath)}` },
    () => parseBioFile(fileUri.fsPath, { rowLimit, qcLimit })
  );
  webview.html = renderInspectorWebviewHtml({ report });
  return { report };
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
  stateRef: { report: ParsedFileReport }
): vscode.Disposable {
  return webview.onDidReceiveMessage(
    async (msg: { type?: string; format?: string; rows?: TableRow[]; recordId?: string }) => {
      if (!msg || typeof msg.type !== "string") return;
      try {
        if (msg.type === "deepScan") {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `SeqLens: Deep-scanning ${path.basename(fileUri.fsPath)}…`,
            },
            async () => {
              const updated = await renderIntoWebview(webview, fileUri, true);
              stateRef.report = updated.report;
            }
          );
          return;
        }

        if (msg.type === "revcomp") {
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
      const stateRef = await renderIntoWebview(webviewPanel.webview, document.uri);
      const tracked: TrackedPanel = { webview: webviewPanel.webview, fileUri: document.uri, stateRef };
      this.trackedPanels.add(tracked);
      const sub = attachWebviewHandlers(webviewPanel.webview, document.uri, stateRef);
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
  const trackedPanels = new Set<TrackedPanel>();

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      "seqlens.gzInspector",
      new GzGenomicsCustomEditor(trackedPanels),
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
        const stateRef = await renderIntoWebview(panel.webview, targetUri);
        const tracked: TrackedPanel = { webview: panel.webview, fileUri: targetUri, stateRef };
        trackedPanels.add(tracked);
        const sub = attachWebviewHandlers(panel.webview, targetUri, stateRef);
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
}

export function deactivate(): void {}
