import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { fixture, hover, open, slicerRuns, waitForRules } from './helpers.js';

describe('in an untrusted workspace', () => {
  it('is not trusted', () => {
    assert.equal(vscode.workspace.isTrusted, false);
  });

  it('lints with the bundled schema and never starts OrcaSlicer', async () => {
    const document = await open('orca-process.json');
    await waitForRules(document.uri, [
      'invalid-value',
      'deprecated-setting',
      'deprecated-value',
      'unknown-setting',
    ]);
    assert.match(await hover(document, '"layer_height"'), /Key: `layer_height`/);

    // Commands can be called by other extensions, whatever the palette shows.
    await vscode.commands.executeCommand('orcaLint.openInSlicer', fixture('a part & more.stl'));
    await vscode.commands.executeCommand('orcaLint.refreshSchema');
    assert.deepEqual(slicerRuns(), []);
  });
});
