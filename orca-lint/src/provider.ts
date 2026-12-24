import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { OrcaSchema } from './schema.js';

const EXPORT_TIMEOUT_MS = 30_000;

export interface SchemaResult {
  schema: OrcaSchema;
  source: 'cache' | 'slicer' | 'bundled';
  /** Why the bundled schema is used, when it was not asked for. */
  warning?: string;
}

export interface LoadSchemaOptions {
  /** The schema to fall back to. Defaults to the one shipped with this package. */
  bundledSchemaPath?: string;
  cacheDir?: string;
  /** Path to the OrcaSlicer executable. When missing, it is looked up. */
  slicerPath?: string;
  /** Set to false to never start OrcaSlicer. */
  allowLaunch?: boolean;
  /** Export again even when a cached schema or an earlier failure is on record. */
  refresh?: boolean;
  timeoutMs?: number;
}

export function defaultCacheDir(): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, 'orca-lint', 'cache');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Caches', 'orca-lint');
  }
  return join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'orca-lint');
}

/** Finds OrcaSlicer at the given path, on the PATH, or where its installers put it. */
export async function findSlicer(slicerPath?: string): Promise<string | undefined> {
  const candidates = slicerPath ? [slicerPath] : defaultSlicerPaths();
  for (const candidate of candidates) {
    try {
      const path = await realpath(candidate);
      if ((await stat(path)).isFile()) {
        await access(path, constants.X_OK);
        return path;
      }
    } catch {
      // Not here; try the next one.
    }
  }
  return undefined;
}

function defaultSlicerPaths(): string[] {
  const { platform, env } = process;
  const names = platform === 'win32' ? ['orca-slicer.exe'] : ['orca-slicer', 'OrcaSlicer'];
  const onPath = (env.PATH ?? '')
    .split(delimiter)
    .filter((directory) => directory !== '')
    .flatMap((directory) => names.map((name) => join(directory, name)));
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')];
    return [
      ...onPath,
      ...roots.filter((root) => root !== undefined && root !== '').map((root) => join(root!, 'OrcaSlicer', 'orca-slicer.exe')),
    ];
  }
  if (platform === 'darwin') {
    return [...onPath, '/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer'];
  }
  return onPath;
}

/** Uses the cached schema of the installed OrcaSlicer, exports it, or falls back to the bundled one. */
export async function loadSchema(options: LoadSchemaOptions = {}): Promise<SchemaResult> {
  const slicer = await findSlicer(options.slicerPath);
  if (!slicer) {
    return bundled(
      options,
      options.slicerPath
        ? `OrcaSlicer was not found at ${options.slicerPath}.`
        : 'OrcaSlicer was not found.',
    );
  }

  const cacheDir = options.cacheDir ?? defaultCacheDir();
  const { mtimeMs, size } = await stat(slicer);
  const key = createHash('sha256').update(JSON.stringify([slicer, mtimeMs, size])).digest('hex').slice(0, 32);
  const cachePath = join(cacheDir, `${key}.json`);
  const failurePath = join(cacheDir, `${key}.failed`);

  if (!options.refresh || options.allowLaunch === false) {
    const cached = await readSchema(cachePath);
    if (cached) {
      return { schema: cached, source: 'cache' };
    }
    const failure = await readFile(failurePath, 'utf8').catch(() => undefined);
    if (failure !== undefined) {
      return bundled(options, `${failure} Refresh the schema to try again.`);
    }
  }
  if (options.allowLaunch === false) {
    return bundled(options, 'The schema of the installed OrcaSlicer is not cached yet, and starting it is not allowed here.');
  }

  let text: string;
  let schema: OrcaSchema;
  try {
    text = await exportSchema(slicer, options.timeoutMs ?? EXPORT_TIMEOUT_MS);
    schema = new OrcaSchema(text);
  } catch (error) {
    const reason = `OrcaSlicer did not export its schema: ${(error as Error).message}`;
    // Without this record, every run would start a slicer that cannot export.
    await writeAtomically(cacheDir, failurePath, reason).catch(() => undefined);
    return bundled(options, reason);
  }
  // A cache that cannot be written only costs another export next time.
  await writeAtomically(cacheDir, cachePath, text)
    .then(() => rm(failurePath, { force: true }))
    .catch(() => undefined);
  return { schema, source: 'slicer' };
}

async function exportSchema(slicer: string, timeout: number): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-lint-'));
  try {
    let failure: { killed?: boolean; code?: unknown } | undefined;
    try {
      await promisify(execFile)(slicer, ['--export-preset-schema', 'orca.json'], {
        cwd: directory,
        timeout,
        killSignal: 'SIGKILL',
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch (error) {
      failure = error as { killed?: boolean; code?: unknown };
    }
    if (failure?.killed) {
      throw new Error(`it did not finish within ${timeout / 1000} seconds. This version may not support --export-preset-schema.`);
    }
    if (failure) {
      throw new Error(`it stopped with ${String(failure.code)}. This version may not support --export-preset-schema.`);
    }
    return await readFile(join(directory, 'orca.json'), 'utf8').catch(() => {
      throw new Error('it wrote no file. This version may not support --export-preset-schema.');
    });
  } finally {
    // Windows can hold on to the directory for a moment after the process is gone.
    await rm(directory, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
}

async function readSchema(path: string): Promise<OrcaSchema | undefined> {
  try {
    return new OrcaSchema(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

async function bundled(options: LoadSchemaOptions, reason: string): Promise<SchemaResult> {
  const path = options.bundledSchemaPath ?? new URL('./orca-schema.json', import.meta.url);
  const schema = new OrcaSchema(await readFile(path, 'utf8'));
  return {
    schema,
    source: 'bundled',
    warning: `${reason} Using the bundled schema of OrcaSlicer ${schema.appVersion}.`,
  };
}

async function writeAtomically(directory: string, path: string, text: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
