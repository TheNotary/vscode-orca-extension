import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const CONFIG_FILE = '.orcalintrc.json';
export const DEFAULT_INCLUDE = ['**/orca-*.json', '**/mat-*.json'];
export const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/orca-schema.json'];

export interface Config {
  include: string[];
  exclude: string[];
  ignoreKeys: string[];
}

export async function readConfig(directory = process.cwd()): Promise<Config> {
  let text: string;
  try {
    text = await readFile(join(directory, CONFIG_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { include: DEFAULT_INCLUDE, exclude: DEFAULT_EXCLUDE, ignoreKeys: [] };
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
  const {
    include = DEFAULT_INCLUDE,
    exclude = DEFAULT_EXCLUDE,
    ignoreKeys = [],
    ...rest
  } = config as Record<string, unknown>;
  const unknown = Object.keys(rest).filter((key) => key !== '$schema');
  if (unknown.length > 0) {
    throw new Error(`${CONFIG_FILE} has unknown options: ${unknown.join(', ')}.`);
  }
  if (!isStringList(include) || !isStringList(exclude) || !isStringList(ignoreKeys)) {
    throw new Error(`"include", "exclude" and "ignoreKeys" in ${CONFIG_FILE} must be lists of strings.`);
  }
  return { include, exclude, ignoreKeys };
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}