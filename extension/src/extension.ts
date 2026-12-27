import {
  fixEdits,
  lint,
  loadSchema,
  parsePreset,
  readConfig,
  type Config,
  type LintOptions,
  type OrcaSchema,
  type TextEdit,
} from 'orca-lint';
import * as vscode from 'vscode';
import { openInSlicer, StlEditorProvider } from './stl.js';

const SOURCE = 'orca-lint';
const LINT_DELAY_MS = 200;
const FIX_ALL = vscode.CodeActionKind.SourceFixAll.append('orcaLint');
const SELECTOR: vscode.DocumentSelector = [{ language: 'json' }, { language: 'jsonc' }];
const CONFIG_DESCRIPTIONS: Record<string, string> = {
  include: 'Glob patterns for preset files to lint, relative to the workspace folder.',
  exclude: 'Glob patterns for files to exclude from linting, relative to the workspace folder.',
  ignoreKeys: 'Exact preset keys to allow without an unknown-setting warning.',
};

export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection(SOURCE);
  const output = vscode.window.createOutputChannel('Orca Lint');
  const timers = new Map<string, NodeJS.Timeout>();
  const configs = new Map<string, Promise<Config>>();
  const shownWarnings = new Set<string>();
  let schema: Promise<OrcaSchema> | undefined;

  async function load(refresh: boolean): Promise<OrcaSchema> {
    const result = await loadSchema({
      bundledSchemaPath: context.asAbsolutePath('dist/orca-schema.json'),
      cacheDir: vscode.Uri.joinPath(context.globalStorageUri, 'schemas').fsPath,
      slicerPath: slicerPath(),
      allowLaunch: vscode.workspace.isTrusted,
      refresh,
    });
    if (result.warning && (refresh || !shownWarnings.has(result.warning))) {
      shownWarnings.add(result.warning);
      void vscode.window.showWarningMessage(result.warning);
    } else if (refresh) {
      void vscode.window.showInformationMessage(
        `Orca Lint now uses the schema of OrcaSlicer ${result.schema.appVersion}.`,
      );
    }
    return result.schema;
  }

  /** The schema is loaded when the first preset is opened, because that can start OrcaSlicer. */
  function getSchema(): Promise<OrcaSchema> {
    schema ??= load(false);
    return schema;
  }

  async function configFor(document: vscode.TextDocument): Promise<Config | undefined> {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!folder) {
      output.appendLine(`Config: none; ${document.uri.fsPath} is outside a workspace.`);
      return undefined;
    }
    const key = folder.uri.toString();
    let config = configs.get(key);
    if (!config) {
      const configPath = vscode.Uri.joinPath(folder.uri, '.orcalintrc.json').fsPath;
      output.appendLine(`Config: loading ${configPath}`);
      config = readConfig(folder.uri.fsPath).then(
        (value) => {
          output.appendLine(`Config: loaded ${configPath}; ignoreKeys=${JSON.stringify(value.ignoreKeys)}`);
          return value;
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          output.appendLine(`Config: failed to load ${configPath}; ${message}`);
          if (!shownWarnings.has(message)) {
            shownWarnings.add(message);
            void vscode.window.showWarningMessage(message);
          }
          throw error;
        },
      );
      configs.set(key, config);
    }
    return config.catch(() => undefined);
  }

  async function lintOptions(document: vscode.TextDocument): Promise<LintOptions> {
    return { ignoreKeys: (await configFor(document))?.ignoreKeys ?? [] };
  }

  async function reload(refresh: boolean): Promise<void> {
    schema = load(refresh);
    await schema;
    await Promise.all(vscode.workspace.textDocuments.map(update));
  }

  async function update(document: vscode.TextDocument): Promise<void> {
    if (!(await isPreset(document, configFor))) {
      diagnostics.delete(document.uri);
      return;
    }
    output.appendLine(`Preset: parsing and linting ${document.uri.fsPath}`);
    const { version } = document;
    const current = await getSchema();
    // A newer version of the document has its own update on the way.
    if (document.isClosed || document.version !== version) {
      return;
    }
    const options = await lintOptions(document);
    const found = toDiagnostics(document, current, options);
    diagnostics.set(document.uri, found);
    output.appendLine(
      `Preset: completed ${document.uri.fsPath}; diagnostics=${found.length}; ` +
        `rules=${found.map(({ code }) => String(code)).join(',') || 'none'}`,
    );
  }

  function schedule(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void update(document);
      }, LINT_DELAY_MS),
    );
  }

  const configWatcher = vscode.workspace.createFileSystemWatcher('**/.orcalintrc.json');
  const refreshConfig = () => {
    configs.clear();
    vscode.workspace.textDocuments.forEach((document) => void update(document));
  };

  context.subscriptions.push(
    diagnostics,
    output,
    configWatcher,
    { dispose: () => timers.forEach((timer) => clearTimeout(timer)) },

    configWatcher.onDidCreate(refreshConfig),
    configWatcher.onDidChange(refreshConfig),
    configWatcher.onDidDelete(refreshConfig),

    vscode.workspace.onDidOpenTextDocument(update),
    vscode.workspace.onDidChangeTextDocument(({ document }) => schedule(document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString();
      clearTimeout(timers.get(key));
      timers.delete(key);
      diagnostics.delete(document.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('orcaLint.slicerPath')) {
        // Without a loaded schema there is nothing to replace yet.
        if (schema) {
          void reload(false);
        }
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (schema) {
        void reload(false);
      }
    }),

    vscode.languages.registerHoverProvider(SELECTOR, {
      async provideHover(document, position) {
        const configHover = configOptionHover(document, position);
        if (configHover) {
          return configHover;
        }
        if (!(await isPreset(document, configFor))) {
          return undefined;
        }
        const offset = document.offsetAt(position);
        const preset = parsePreset(document.getText());
        const entry = preset.entries.find(
          ({ keyNode }) => offset >= keyNode.offset && offset < keyNode.offset + keyNode.length,
        );
        const text = entry && (await getSchema()).describe(entry.key, preset.type);
        return text === undefined
          ? undefined
          : new vscode.Hover(
              new vscode.MarkdownString(text),
              toRange(document, entry!.keyNode),
            );
      },
    }),

        vscode.languages.registerCompletionItemProvider(
          SELECTOR,
          {
            async provideCompletionItems(document, position) {
              if (!(await isPreset(document, configFor))) {
                return undefined;
              }

              const line = document.lineAt(position.line).text;
              const beforeCursor = line.slice(0, position.character);
              const match = beforeCursor.match(/^\s*"([^"\n]*)$/);
              if (!match) {
                return undefined;
              }

              const preset = parsePreset(document.getText());
              if (!preset.type) {
                return undefined;
              }

              const fragment = match[1]!;
              const fragmentStart = position.character - fragment.length;
              const range = new vscode.Range(
                position.line,
                fragmentStart,
                position.line,
                position.character,
              );
              const query = fragment.toLowerCase();
              const current = await getSchema();
              return current
                .settingKeys(preset.type)
                .filter((key) => key.toLowerCase().includes(query))
                .map((key) => {
                  const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
                  item.range = range;
                  item.insertText = key;
                  const description = current.setting(preset.type!, key)?.markdownDescription;
                  if (description) {
                    item.documentation = new vscode.MarkdownString(description);
                  }
                  return item;
                });
            },
          },
          '"',
        ),

    vscode.languages.registerCodeActionsProvider(
      SELECTOR,
      {
        async provideCodeActions(document, range, { only }) {
          if (!(await isPreset(document, configFor))) {
            return [];
          }
          const current = await getSchema();
          const actions: vscode.CodeAction[] = [];

          if (!only || only.contains(vscode.CodeActionKind.QuickFix)) {
            const text = document.getText();
            for (const problem of lint(text, current, await lintOptions(document))) {
              const problemRange = toRange(document, problem);
              if (problem.fix && problemRange.intersection(range)) {
                const action = new vscode.CodeAction(
                  `Fix ${text.slice(problem.offset, problem.offset + problem.length)}`,
                  vscode.CodeActionKind.QuickFix,
                );
                action.diagnostics = vscode.languages
                  .getDiagnostics(document.uri)
                  .filter((d) => d.source === SOURCE && d.range.isEqual(problemRange));
                action.isPreferred = true;
                action.edit = toWorkspaceEdit(document, problem.fix);
                actions.push(action);
              }
            }
          }

          if (only?.contains(FIX_ALL)) {
            const edits = fixEdits(document.getText(), current);
            if (edits.length > 0) {
              const action = new vscode.CodeAction('Fix all OrcaSlicer preset problems', FIX_ALL);
              action.edit = toWorkspaceEdit(document, edits);
              actions.push(action);
            }
          }
          return actions;
        },
      },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, FIX_ALL] },
    ),

    vscode.commands.registerCommand('orcaLint.fixAll', async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document || !(await isPreset(document, configFor))) {
        void vscode.window.showInformationMessage('Open an OrcaSlicer preset to fix it.');
        return;
      }
      const current = await getSchema();
      await vscode.workspace.applyEdit(
        toWorkspaceEdit(document, fixEdits(document.getText(), current)),
      );
    }),
    vscode.commands.registerCommand('orcaLint.refreshSchema', () => reload(true)),
    vscode.commands.registerCommand('orcaLint.openInSlicer', (target: vscode.Uri | string) =>
      openInSlicer(typeof target === 'string' ? vscode.Uri.parse(target, true) : target, slicerPath()),
    ),
    vscode.window.registerCustomEditorProvider(StlEditorProvider.viewType, new StlEditorProvider()),
  );

  vscode.workspace.textDocuments.forEach((document) => void update(document));
}

function slicerPath(): string | undefined {
  return vscode.workspace.getConfiguration('orcaLint').get<string>('slicerPath') || undefined;
}

function configOptionHover(
  document: vscode.TextDocument,
  position: vscode.Position,
): vscode.Hover | undefined {
  if (!document.fileName.endsWith('/.orcalintrc.json') && document.fileName !== '.orcalintrc.json') {
    return undefined;
  }
  const range = document.getWordRangeAtPosition(position, /[A-Za-z_$][\w$]*/);
  const option = range && document.getText(range);
  const description = option && CONFIG_DESCRIPTIONS[option];
  return description ? new vscode.Hover(new vscode.MarkdownString(description), range) : undefined;
}

async function isPreset(
  document: vscode.TextDocument,
  configFor: (document: vscode.TextDocument) => Promise<Config | undefined>,
): Promise<boolean> {
  if (vscode.languages.match(SELECTOR, document) === 0) {
    return false;
  }
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) {
    return false;
  }
  const config = await configFor(document);
  if (!config) {
    return false;
  }
  const matches = (globs: string[]) =>
    globs.some(
      (glob) =>
        vscode.languages.match(
          { pattern: folder ? new vscode.RelativePattern(folder, glob) : glob },
          document,
        ) > 0,
    );
  return matches(config.include) && !matches(config.exclude);
}

function toDiagnostics(
  document: vscode.TextDocument,
  schema: OrcaSchema,
  options: LintOptions,
): vscode.Diagnostic[] {
  return lint(document.getText(), schema, options)
    // VS Code reports syntax errors in JSON files itself.
    .filter(({ rule }) => rule !== 'syntax' || document.languageId !== 'json')
    .map((problem) => {
      const diagnostic = new vscode.Diagnostic(
        toRange(document, problem),
        problem.message,
        problem.severity === 'error'
          ? vscode.DiagnosticSeverity.Error
          : vscode.DiagnosticSeverity.Warning,
      );
      diagnostic.source = SOURCE;
      diagnostic.code = problem.rule;
      if (problem.rule === 'deprecated-setting') {
        diagnostic.tags = [vscode.DiagnosticTag.Deprecated];
      }
      return diagnostic;
    });
}

function toWorkspaceEdit(document: vscode.TextDocument, edits: TextEdit[]): vscode.WorkspaceEdit {
  const result = new vscode.WorkspaceEdit();
  for (const edit of edits) {
    result.replace(document.uri, toRange(document, edit), edit.text);
  }
  return result;
}

function toRange(
  document: vscode.TextDocument,
  { offset, length }: { offset: number; length: number },
): vscode.Range {
  return new vscode.Range(document.positionAt(offset), document.positionAt(offset + length));
}
