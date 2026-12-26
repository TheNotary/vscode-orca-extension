import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { preset, schemaPath } from './helpers.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

describe('orca-lint', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'orca-lint-cli-'));
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function write(name: string, text: string): void {
    writeFileSync(join(directory, name), text);
  }

  function read(name: string): string {
    return readFileSync(join(directory, name), 'utf8');
  }

  function run(...args: string[]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], {
      cwd: directory,
      encoding: 'utf8',
    });
    return { status, stdout, stderr };
  }

  const lint = (...args: string[]) => run('--schema', schemaPath, ...args);

  it('shows help and the version', () => {
    expect(run('--help')).toMatchObject({ status: 0, stdout: expect.stringContaining('Usage: orca-lint') });
    expect(run('--version')).toMatchObject({ status: 0, stdout: expect.stringMatching(/^\d+\.\d+\.\d+\n$/) });
  });

  it('only reads by default', () => {
    const text = preset('process', { wall_filament: '1' });
    write('orca-a.json', text);
    const result = lint();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('orca-a.json\n  4:5  warning');
    expect(result.stdout).toContain('1 problem can be fixed with --fix.');
    expect(read('orca-a.json')).toBe(text);
  });

  it('fixes with --fix and reports what is left', () => {
    write('orca-a.json', preset('process', { wall_filament: '1', layer_height: 'x' }));
    const result = lint('--fix');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('orca-a.json (fixed)');
    expect(result.stdout).toContain('1 file checked: 1 error, 0 warnings.');
    expect(JSON.parse(read('orca-a.json'))).toMatchObject({ outer_wall_filament_id: '0', layer_height: 'x' });
  });

  it('finds files by the default globs, the configuration and the arguments', () => {
    const files = (...args: string[]) =>
      (JSON.parse(lint('--format', 'json', ...args).stdout) as { file: string }[]).map(({ file }) =>
        file.replaceAll('\\', '/'),
      );
    mkdirSync(join(directory, 'sub'));
    for (const name of ['orca-a.json', 'sub/mat-b.json', 'sub/other.json', 'orca-schema.json']) {
      write(name, preset('process', {}));
    }
    expect(files()).toEqual(['orca-a.json', 'sub/mat-b.json']);
    expect(files('sub')).toEqual(['sub/mat-b.json']);
    expect(files('sub/other.json')).toEqual(['sub/other.json']);
    expect(files('sub/*.json')).toEqual(['sub/mat-b.json', 'sub/other.json']);
    write('.orcalintrc.json', '{"include": ["**/other.json"]}');
    expect(files()).toEqual(['sub/other.json']);
  });

  it('ignores configured unknown keys', () => {
    write('orca-a.json', preset('filament', { metadata: 'custom', made_up: '1' }));
    write('.orcalintrc.json', '{"ignoreKeys": ["metadata"]}');
    const result = lint('--format', 'json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)[0].problems.map(({ rule }: { rule: string }) => rule)).toEqual([
      'unknown-setting',
    ]);
  });

  it('exits with 2 when it cannot run', () => {
    expect(run('--nope').status).toBe(2);
    expect(lint('missing.json')).toMatchObject({ status: 2, stderr: expect.stringContaining('No files match') });
    expect(lint('--format', 'xml').status).toBe(2);
    write('.orcalintrc.json', '{"slicerPath": "./evil"}');
    expect(lint()).toMatchObject({ status: 2, stderr: expect.stringContaining('unknown options: slicerPath') });
  });

  it('warns on stderr when it uses the bundled schema', () => {
    write('orca-a.json', preset('process', {}));
    const result = run('--slicer-path', join(directory, 'nothing'), '--format', 'json');
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Using the bundled schema');
    expect(JSON.parse(result.stdout)).toHaveLength(1);
  });
});
