import { rmSync } from 'node:fs';
import { build } from 'esbuild';

const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  // The CommonJS build of jsonc-parser loads its parts in a way that cannot be bundled.
  mainFields: ['module', 'main'],
  // Only used to find the bundled schema, whose path the extension passes in.
  logOverride: { 'empty-import-meta': 'silent' },
};

for (const directory of ['dist', 'out']) {
  rmSync(directory, { recursive: true, force: true });
}
await build({ ...shared, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', minify: true });
await build({
  ...shared,
  entryPoints: ['test/trusted.test.ts', 'test/untrusted.test.ts'],
  outdir: 'out',
  sourcemap: 'inline',
});
