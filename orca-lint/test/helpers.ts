import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OrcaSchema } from '../src/schema.js';

export const schemaPath = fileURLToPath(new URL('../../orca-schema.json', import.meta.url));
export const schemaText = readFileSync(schemaPath, 'utf8');
export const schema = new OrcaSchema(schemaText);

export function preset(type: string, settings: Record<string, unknown>): string {
  return `${JSON.stringify({ type, name: 'Test', ...settings }, null, 4)}\n`;
}
