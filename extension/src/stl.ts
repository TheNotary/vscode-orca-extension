import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { basename } from 'node:path';
import { findSlicer } from 'orca-lint';
import * as vscode from 'vscode';

/** Shows a page with a button, so that opening an STL file by accident does not start OrcaSlicer. */
export class StlEditorProvider implements vscode.CustomReadonlyEditorProvider {
  static readonly viewType = 'orcaLint.stl';

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => undefined };
  }

  resolveCustomEditor({ uri }: vscode.CustomDocument, { webview }: vscode.WebviewPanel): void {
    webview.options = { enableCommandUris: ['orcaLint.openInSlicer'], localResourceRoots: [] };
    webview.html = renderPage(uri);
  }
}

export function renderPage(uri: vscode.Uri): string {
  const command = `command:orcaLint.openInSlicer?${encodeURIComponent(JSON.stringify([uri.toString()]))}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
  <title>STL</title>
  <style>
    body { display: flex; flex-direction: column; align-items: center; justify-content: center; height: 90vh; }
    a { padding: 8px 16px; color: var(--vscode-button-foreground); background: var(--vscode-button-background); text-decoration: none; }
    a:hover { color: var(--vscode-button-foreground); background: var(--vscode-button-hoverBackground); }
  </style>
</head>
<body>
  <p>${escapeHtml(basename(uri.path))}</p>
  <a role="button" href="${escapeHtml(command)}">Open in OrcaSlicer</a>
</body>
</html>`;
}

export async function openInSlicer(uri: vscode.Uri, slicerPath: string | undefined): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage('Trust this workspace to open files in OrcaSlicer.');
    return;
  }
  if (uri.scheme !== 'file') {
    void vscode.window.showErrorMessage('Only files on this computer can be opened in OrcaSlicer.');
    return;
  }
  const slicer = await findSlicer(slicerPath);
  if (!slicer) {
    void vscode.window.showErrorMessage(
      'OrcaSlicer was not found. Set "orcaLint.slicerPath" to the path of its executable.',
    );
    return;
  }
  try {
    const child = spawn(slicer, [uri.fsPath], { detached: true, stdio: 'ignore' });
    await once(child, 'spawn');
    child.unref();
  } catch (error) {
    void vscode.window.showErrorMessage(`OrcaSlicer did not start: ${(error as Error).message}`);
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
