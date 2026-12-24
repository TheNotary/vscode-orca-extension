#!/usr/bin/env node
import { readFile, stat, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { glob } from 'tinyglobby';
import { fix, lint, type Problem } from './lint.js';
import { loadSchema } from './provider.js';
import { OrcaSchema } from './schema.js';

const CONFIG_FILE = '.orcalintrc.json';
const DEFAULT_INCLUDE = ['**/orca-*.json', '**/mat-*.json'];
const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/orca-schema.json'];

const HELP = `Usage: orca-lint [options] [files, directories or globs...]

Checks OrcaSlicer preset files. Without paths, it checks the files that match
${DEFAULT_INCLUDE.join(' and ')} in the current directory.

Options:
  --fix                 Fix what can be fixed deterministically: renamed and
                        removed settings, and values that have a new spelling
  --format <format>     Output format: text (default) or json
  --schema <file>       Use this schema file instead of OrcaSlicer's
  --slicer-path <file>  Path to the OrcaSlicer executable
  --refresh-schema      Export the schema from OrcaSlicer again
  -h, --help            Show this help
  -v, --version         Show the version

Configuration:
  ${CONFIG_FILE} in the current directory can set "include" and "exclude",
  both lists of globs.

Exit codes:
  0  No errors (there may be warnings)
  1  At least one error
  2  orca-lint could not run
`;

interface Config {
  include: string[];
  exclude: string[];
}

interface FileResult {
  file: string;
  fixed: boolean;
  problems: (Omit<Problem, 'fix'> & { line: number; column: number; fixable: boolean })[];
}

async function main(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      fix: { type: 'boolean', default: false },
      format: { type: 'string', default: 'text' },
      schema: { type: 'string' },
      'slicer-path': { type: 'string' },
      'refresh-schema': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });

  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = await readFile(new URL('../package.json', import.meta.url), 'utf8');
    process.stdout.write(`${(JSON.parse(manifest) as { version: string }).version}\n`);
    return 0;
  }
  if (values.format !== 'text' && values.format !== 'json') {
    throw new Error(`Unknown format "${values.format}". Expected text or json.`);
  }

  const files = await findFiles(positionals, await readConfig());
  if (files.length === 0) {
    if (positionals.length > 0) {
      throw new Error(`No files match ${positionals.join(' ')}.`);
    }
    process.stderr.write('No preset files found.\n');
  }

  let schema: OrcaSchema;
  if (values.schema !== undefined) {
    schema = new OrcaSchema(await readFile(values.schema, 'utf8'));
  } else {
    const result = await loadSchema({
      slicerPath: values['slicer-path'],
      refresh: values['refresh-schema'],
    });
    schema = result.schema;
    if (result.warning) {
      process.stderr.write(`Warning: ${result.warning}\n`);
    }
  }

  const results: FileResult[] = [];
  for (const file of files) {
    results.push(await checkFile(file, schema, values.fix));
  }
  process.stdout.write(
    values.format === 'json' ? `${JSON.stringify(results, null, 2)}\n` : formatText(results, values.fix),
  );
  return results.some(({ problems }) => problems.some(({ severity }) => severity === 'error')) ? 1 : 0;
}

async function readConfig(): Promise<Config> {
  let text: string;
  try {
    text = await readFile(CONFIG_FILE, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { include: DEFAULT_INCLUDE, exclude: DEFAULT_EXCLUDE };
    }
    throw error;
  }

  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new Error(`${CONFIG_FILE} is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error(`${CONFIG_FILE} must hold a JSON object.`);
  }
  const { include = DEFAULT_INCLUDE, exclude = DEFAULT_EXCLUDE, ...rest } = config as Record<string, unknown>;
  // The slicer's path is not accepted here: a repository must not choose what gets executed.
  const unknown = Object.keys(rest).filter((key) => key !== '$schema');
  if (unknown.length > 0) {
    throw new Error(`${CONFIG_FILE} has unknown options: ${unknown.join(', ')}.`);
  }
  if (!isStringList(include) || !isStringList(exclude)) {
    throw new Error(`"include" and "exclude" in ${CONFIG_FILE} must be lists of globs.`);
  }
  return { include, exclude };
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

async function findFiles(paths: string[], config: Config): Promise<string[]> {
  const options = { ignore: config.exclude, absolute: true, dot: true, expandDirectories: false };
  if (paths.length === 0) {
    return (await glob(config.include, options)).sort();
  }
  const files = new Set<string>();
  for (const path of paths) {
    const stats = await stat(path).catch(() => undefined);
    // A file that is named explicitly is checked whatever the globs say.
    const found = stats?.isFile()
      ? [resolve(path)]
      : stats?.isDirectory()
        ? await glob(config.include, { ...options, cwd: resolve(path) })
        : await glob(path.replaceAll('\\', '/'), options);
    for (const file of found) {
      files.add(resolve(file));
    }
  }
  return [...files].sort();
}

async function checkFile(path: string, schema: OrcaSchema, shouldFix: boolean): Promise<FileResult> {
  let text = await readFile(path, 'utf8');
  let fixed = false;
  if (shouldFix) {
    const next = fix(text, schema);
    if (next !== text) {
      await writeFile(path, next);
      text = next;
      fixed = true;
    }
  }
  return {
    file: relative(process.cwd(), path),
    fixed,
    problems: lint(text, schema).map(({ fix: edits, ...problem }) => ({
      ...problem,
      ...position(text, problem.offset),
      fixable: edits !== undefined,
    })),
  };
}

function position(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return {
    line: before.split('\n').length,
    column: offset - before.lastIndexOf('\n'),
  };
}

function formatText(results: FileResult[], shouldFix: boolean): string {
  const lines: string[] = [];
  for (const { file, fixed, problems } of results) {
    if (fixed || problems.length > 0) {
      lines.push(fixed ? `${file} (fixed)` : file);
      for (const { line, column, severity, message, rule } of problems) {
        lines.push(`  ${line}:${column}  ${severity}  ${message}  ${rule}`);
      }
      lines.push('');
    }
  }

  const all = results.flatMap(({ problems }) => problems);
  const errors = all.filter(({ severity }) => severity === 'error').length;
  const fixable = all.filter((problem) => problem.fixable).length;
  lines.push(
    `${count(results.length, 'file')} checked: ${count(errors, 'error')}, ${count(all.length - errors, 'warning')}.`,
  );
  if (fixable > 0 && !shouldFix) {
    lines.push(`${count(fixable, 'problem')} can be fixed with --fix.`);
  }
  return `${lines.join('\n')}\n`;
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? '' : 's'}`;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`orca-lint: ${(error as Error).message}\n`);
    process.exitCode = 2;
  },
);
