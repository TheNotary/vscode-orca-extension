import { chmod, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSchema, type LoadSchemaOptions } from '../src/provider.js';
import { schemaPath } from './helpers.js';

// The fake slicer is a script with a shebang, which Windows cannot execute.
describe.skipIf(process.platform === 'win32')('loadSchema', () => {
  let directory: string;
  let slicer: string;
  let options: LoadSchemaOptions;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-lint-test-'));
    slicer = join(directory, 'orca-slicer');
    options = { slicerPath: slicer, cacheDir: join(directory, 'cache'), bundledSchemaPath: schemaPath };
  });

  afterEach(() => rm(directory, { recursive: true, force: true }));

  async function writeSlicer(body: string): Promise<void> {
    await writeFile(
      slicer,
      `#!${process.execPath}\nconst fs = require('node:fs');\nfs.appendFileSync(${JSON.stringify(join(directory, 'runs'))}, JSON.stringify(process.argv.slice(2)) + '\\n');\n${body}\n`,
    );
    await chmod(slicer, 0o755);
  }

  const exportSchema = `fs.copyFileSync(${JSON.stringify(schemaPath)}, process.argv[3]);`;

  async function runs(): Promise<string[]> {
    const text = await readFile(join(directory, 'runs'), 'utf8').catch(() => '');
    return text.split('\n').filter((line) => line !== '');
  }

  it('exports once and then uses the cache', async () => {
    await writeSlicer(exportSchema);
    expect(await loadSchema(options)).toMatchObject({ source: 'slicer' });
    expect(await loadSchema(options)).toMatchObject({ source: 'cache' });
    expect(await runs()).toEqual(['["--export-preset-schema","orca.json"]']);
    expect((await readdir(join(directory, 'cache'))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('exports again when the executable changes or a refresh is asked for', async () => {
    await writeSlicer(exportSchema);
    await loadSchema(options);
    await utimes(slicer, new Date(0), new Date(0));
    expect(await loadSchema(options)).toMatchObject({ source: 'slicer' });
    expect(await loadSchema({ ...options, refresh: true })).toMatchObject({ source: 'slicer' });
    expect(await runs()).toHaveLength(3);
  });

  it.each([
    ['writes nothing', '', 'wrote no file'],
    ['fails', 'process.exit(3);', 'stopped with 3'],
    ['writes something else', "fs.writeFileSync(process.argv[3], '{}');", 'Not an OrcaSlicer preset schema'],
  ])('falls back and remembers it when the slicer %s', async (_name, body, reason) => {
    await writeSlicer(body);
    for (let i = 0; i < 2; i++) {
      const result = await loadSchema(options);
      expect(result.source).toBe('bundled');
      expect(result.warning).toContain(reason);
    }
    expect(await runs()).toHaveLength(1);
  });

  it('recovers from a remembered failure with a refresh', async () => {
    await writeSlicer('process.exit(fs.existsSync(__dirname + "/ready") ? (' + `fs.copyFileSync(${JSON.stringify(schemaPath)}, process.argv[3]), 0) : 1);`);
    expect(await loadSchema(options)).toMatchObject({ source: 'bundled' });
    await writeFile(join(directory, 'ready'), '');
    expect(await loadSchema({ ...options, refresh: true })).toMatchObject({ source: 'slicer' });
    expect(await loadSchema(options)).toMatchObject({ source: 'cache' });
  });

  it('stops a slicer that opens its window instead', async () => {
    await writeSlicer('setInterval(() => {}, 1000);');
    const result = await loadSchema({ ...options, timeoutMs: 500 });
    expect(result.source).toBe('bundled');
    expect(result.warning).toContain('did not finish within 0.5 seconds');
  });

  it('never launches when that is not allowed, but still reads the cache', async () => {
    await writeSlicer(exportSchema);
    expect(await loadSchema({ ...options, allowLaunch: false })).toMatchObject({ source: 'bundled' });
    expect(await runs()).toEqual([]);
    await loadSchema(options);
    expect(await loadSchema({ ...options, allowLaunch: false })).toMatchObject({ source: 'cache' });
  });

  it('falls back when there is no slicer', async () => {
    const result = await loadSchema(options);
    expect(result.source).toBe('bundled');
    expect(result.warning).toContain('was not found at');
  });
});
