import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import {
  canRunFakeSlicer,
  completions,
  fixture,
  hover,
  open,
  problems,
  slicerRuns,
  waitFor,
  waitForRules,
} from './helpers.js';

const ALL_RULES = ['invalid-value', 'deprecated-setting', 'deprecated-value', 'unknown-setting'];

describe('in a trusted workspace', () => {
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('reports problems where they are', async () => {
    const document = await open('orca-process.json');
    const found = await waitForRules(document.uri, ALL_RULES);
    assert.deepEqual(
      found.map(({ range }) => document.getText(range)),
      ['"thick"', '"wall_filament"', '"-1"', '"made_up"'],
    );
    assert.equal(found[0]!.severity, vscode.DiagnosticSeverity.Error);
    assert.deepEqual(found[1]!.tags, [vscode.DiagnosticTag.Deprecated]);
    assert.match(found[1]!.message, /Renamed to outer_wall_filament_id/);
  });

  it('ignores JSON files that are not presets', async () => {
    const preset = await open('orca-process.json');
    const other = await open('other.json');
    await waitForRules(preset.uri, ALL_RULES);
    assert.deepEqual(problems(other.uri), []);
    assert.equal(await hover(other, '"layer_height"'), '');
  });

  it('suggests options in .orcalintrc.json', async () => {
    const config = fixture('.orcalintrc.json');
    await vscode.workspace.fs.writeFile(config, Buffer.from('{}'));
    try {
      const document = await open('.orcalintrc.json');
      const items = await completions(document, new vscode.Position(0, 1));
      const labels = items.map(({ label }) => (typeof label === 'string' ? label : label.label));
      assert.deepEqual(
        labels.filter((label) => ['include', 'exclude', 'ignoreKeys'].includes(label)).sort(),
        ['include', 'exclude', 'ignoreKeys'].sort(),
      );
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await vscode.workspace.fs.delete(config);
    }
  });

  it('describes .orcalintrc.json options on hover', async () => {
    const directory = fixture('.config-hover');
    const config = vscode.Uri.joinPath(directory, '.orcalintrc.json');
    await vscode.workspace.fs.createDirectory(directory);
    await vscode.workspace.fs.writeFile(
      config,
      Buffer.from('{"include": [], "exclude": [], "ignoreKeys": []}'),
    );
    try {
      const document = await open('.config-hover/.orcalintrc.json');
      assert.match(await hover(document, '"include"'), /Glob patterns for preset files to lint/);
      assert.match(await hover(document, '"exclude"'), /Glob patterns for files to exclude/);
      assert.match(await hover(document, '"ignoreKeys"'), /Exact preset keys to allow/);
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await vscode.workspace.fs.delete(directory, { recursive: true });
    }
  });

  it('reports invalid .orcalintrc.json options', async () => {
    const config = fixture('.orcalintrc.json');
    await vscode.workspace.fs.writeFile(
      config,
      Buffer.from('{"include": [1], "made_up": true}'),
    );
    try {
      const document = await open('.orcalintrc.json');
      const found = await waitFor('config diagnostics', () => {
        const diagnostics = vscode.languages.getDiagnostics(document.uri);
        return diagnostics.length >= 2 ? diagnostics : undefined;
      });
      assert.ok(found.some(({ message }) => message.includes('string')));
      assert.ok(found.some(({ message }) => message.includes('made_up')));
      assert.deepEqual(problems(document.uri), []);
    } finally {
      await vscode.workspace.fs.delete(config);
    }
  });

  it('follows the include setting in .orcalintrc.json', async () => {
    const document = await open('other.json');
    const config = fixture('.orcalintrc.json');
    try {
      await vscode.workspace.fs.writeFile(config, Buffer.from('{"include": ["other.json"]}'));
      await waitForRules(document.uri, ['invalid-value']);
    } finally {
      await vscode.workspace.fs.delete(config);
    }
    await waitForRules(document.uri, []);
  });

  it('ignores configured custom keys in a filament preset', async () => {
    const document = await open('orca-filament.json');
    const config = fixture('.orcalintrc.json');
    await vscode.workspace.fs.writeFile(config, Buffer.from('{"ignoreKeys": ["metadata"]}'));
    try {
      const found = await waitForRules(document.uri, ['unknown-setting']);
      assert.equal(document.getText(found[0]!.range), '"made_up"');
    } finally {
      await vscode.workspace.fs.delete(config);
    }
  });

  it('updates while typing', async () => {
    const document = await open('orca-process.json');
    const [invalid] = await waitForRules(document.uri, ALL_RULES);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, invalid!.range, '"0.2"');
    await vscode.workspace.applyEdit(edit);
    await waitForRules(document.uri, ALL_RULES.slice(1));
  });

  it('describes settings on hover', async () => {
    const document = await open('orca-process.json');
    assert.match(await hover(document, '"ironing_angle"'), /angle of ironing lines/);
    assert.match(await hover(document, '"wall_filament"'), /Deprecated/);
    assert.equal(await hover(document, '"thick"'), '');
  });

  it('suggests matching settings while entering a key', async () => {
    const document = await open('orca-process.json');
    const key = '"layer_height"';
    const keyStart = document.getText().indexOf(key);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(keyStart + 1), document.positionAt(keyStart + 1 + 'layer_height'.length)),
      'temp',
    );
    await vscode.workspace.applyEdit(edit);

    const position = document.positionAt(keyStart + 1 + 'temp'.length);
    const items = await completions(document, position);
    const labels = items.map(({ label }) => (typeof label === 'string' ? label : label.label));

    assert.ok(labels.includes('standby_temperature_delta'));
    const filamentTemperature = items.find(
      ({ label }) =>
        (typeof label === 'string' ? label : label.label) ===
        'filament_preheat_temperature_delta',
    );
    assert.ok(filamentTemperature);
    assert.ok(filamentTemperature.range instanceof vscode.Range);
    assert.equal(document.getText(filamentTemperature.range), 'temp');
  });

  it('offers a quick fix for one problem', async () => {
    const document = await open('orca-process.json');
    const found = await waitForRules(document.uri, ALL_RULES);
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      'vscode.executeCodeActionProvider',
      document.uri,
      found[1]!.range,
      vscode.CodeActionKind.QuickFix.value,
    );
    const action = actions.find(({ title }) => title === 'Fix "wall_filament"');
    assert.ok(action?.edit);
    await vscode.workspace.applyEdit(action.edit);
    assert.match(document.getText(), /"outer_wall_filament_id": "0",\r?\n {4}"ironing_angle": "-1"/);
  });

  for (const [name, run] of [
    ['the command', () => vscode.commands.executeCommand('orcaLint.fixAll')],
    [
      'the source action',
      async () => {
        const { document } = vscode.window.activeTextEditor!;
        const [action] = await vscode.commands.executeCommand<vscode.CodeAction[]>(
          'vscode.executeCodeActionProvider',
          document.uri,
          new vscode.Range(0, 0, document.lineCount, 0),
          'source.fixAll.orcaLint',
        );
        await vscode.workspace.applyEdit(action!.edit!);
      },
    ],
  ] as const) {
    it(`fixes everything with ${name}`, async () => {
      const document = await open('orca-process.json');
      await waitForRules(document.uri, ALL_RULES);
      await run();
      assert.deepEqual(JSON.parse(document.getText()), {
        type: 'process',
        name: 'Fixture',
        layer_height: 'thick',
        outer_wall_filament_id: '0',
        ironing_angle: '0',
        made_up: '1',
      });
      await waitForRules(document.uri, ['invalid-value', 'unknown-setting']);
    });
  }

  it('shows a page for STL files without starting OrcaSlicer', async () => {
    const before = slicerRuns().length;
    const uri = fixture('a part & more.stl');
    await vscode.commands.executeCommand('vscode.open', uri);
    const input = await waitFor('the STL page', () => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return tab instanceof vscode.TabInputCustom && tab;
    });
    assert.equal(input.viewType, 'orcaLint.stl');
    assert.equal(input.uri.toString(), uri.toString());
    assert.equal(slicerRuns().length, before);
  });

  describe('with OrcaSlicer installed', () => {
    before(function () {
      if (!canRunFakeSlicer) {
        this.skip();
      }
    });

    it('uses the schema that OrcaSlicer exports, and exports it once', async () => {
      const document = await open('orca-process.json');
      assert.equal(await hover(document, '"layer_height"'), 'Exported by the fake slicer');
      const exports = () => slicerRuns().filter(([first]) => first === '--export-preset-schema').length;
      assert.equal(exports(), 1);
      await vscode.commands.executeCommand('orcaLint.refreshSchema');
      assert.equal(exports(), 2);
    });

    it('opens an STL file in OrcaSlicer', async () => {
      const uri = fixture('a part & more.stl');
      // The page passes the address as text.
      await vscode.commands.executeCommand('orcaLint.openInSlicer', uri.toString());
      await waitFor('OrcaSlicer to start', () => slicerRuns().some(([first]) => first === uri.fsPath));
    });
  });
});
