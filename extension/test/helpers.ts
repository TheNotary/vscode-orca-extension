import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';

/** The fake slicer is a script with a shebang, which Windows cannot execute. */
export const canRunFakeSlicer = process.platform !== 'win32';

export function fixture(name: string): vscode.Uri {
  return vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0]!.uri, name);
}

export async function open(name: string): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(fixture(name));
  await vscode.window.showTextDocument(document);
  return document;
}

export async function waitFor<T>(what: string, get: () => T | undefined | false): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const value = get();
    if (value !== undefined && value !== false) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

export function problems(uri: vscode.Uri): vscode.Diagnostic[] {
  return vscode.languages.getDiagnostics(uri).filter(({ source }) => source === 'orca-lint');
}

export function waitForRules(uri: vscode.Uri, expected: string[]): Promise<vscode.Diagnostic[]> {
  return waitFor(`the problems ${expected.join(', ')}`, () => {
    const found = problems(uri);
    return found.map(({ code }) => code).join() === expected.join() && found;
  });
}

export async function hover(document: vscode.TextDocument, text: string): Promise<string> {
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    'vscode.executeHoverProvider',
    document.uri,
    document.positionAt(document.getText().indexOf(text) + 1),
  );
  return hovers
    .flatMap(({ contents }) => contents)
    .map((content) => (typeof content === 'string' ? content : content.value))
    .join('\n');
}

export async function completions(
  document: vscode.TextDocument,
  position: vscode.Position,
): Promise<vscode.CompletionItem[]> {
  const result = await vscode.commands.executeCommand<
    vscode.CompletionList | vscode.CompletionItem[] | undefined
  >('vscode.executeCompletionItemProvider', document.uri, position);
  return result instanceof vscode.CompletionList ? result.items : (result ?? []);
}

export function slicerRuns(): string[][] {
  try {
    return readFileSync(process.env.ORCA_LINT_SLICER_LOG!, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as string[]);
  } catch {
    return [];
  }
}
