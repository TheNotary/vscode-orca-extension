import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@vscode/test-cli';

const root = fileURLToPath(new URL('.', import.meta.url));
// Set to the folder of an unpacked .vsix to test the package instead of the sources.
const extensionDevelopmentPath = process.env.ORCA_LINT_EXTENSION_PATH || root;

/** Each run gets its own workspace, profile and fake OrcaSlicer, so nothing carries over. */
function configure(label, enableWorkspaceTrust) {
  // The path is kept short because VS Code puts a socket in the profile folder.
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'orca-')));
  const workspaceFolder = join(directory, 'workspace');
  const slicer = join(directory, 'orca-slicer');
  const slicerLog = join(directory, 'slicer.log');
  const slicerSchema = join(directory, 'schema.json');
  cpSync(join(root, 'test/fixtures'), workspaceFolder, { recursive: true });

  // The description tells the tests which schema is in use.
  const schema = JSON.parse(readFileSync(join(root, '../orca-schema.json'), 'utf8'));
  schema.$defs.process.properties.layer_height.markdownDescription = 'Exported by the fake slicer';
  writeFileSync(slicerSchema, JSON.stringify(schema));
  writeFileSync(
    slicer,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--export-preset-schema') fs.copyFileSync(${JSON.stringify(slicerSchema)}, args[1]);
fs.appendFileSync(${JSON.stringify(slicerLog)}, JSON.stringify(args) + '\\n');
`,
  );
  chmodSync(slicer, 0o755);

  const userDataDir = join(directory, 'user');
  mkdirSync(join(userDataDir, 'User'), { recursive: true });
  writeFileSync(
    join(userDataDir, 'User/settings.json'),
    JSON.stringify({
      'orcaLint.slicerPath': slicer,
      'security.workspace.trust.startupPrompt': 'never',
    }),
  );

  return {
    label,
    files: `out/${label}.test.js`,
    extensionDevelopmentPath,
    workspaceFolder,
    enableWorkspaceTrust,
    launchArgs: ['--disable-extensions', `--user-data-dir=${userDataDir}`],
    env: { ORCA_LINT_SLICER_LOG: slicerLog },
    mocha: { ui: 'bdd', timeout: 30_000 },
  };
}

export default defineConfig([configure('trusted', false), configure('untrusted', true)]);
