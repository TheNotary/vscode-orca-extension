// Writes a minified copy of the reference schema to the path given as the first argument.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const destination = process.argv[2];
const source = new URL('../orca-schema.json', import.meta.url);
mkdirSync(dirname(destination), { recursive: true });
writeFileSync(destination, JSON.stringify(JSON.parse(readFileSync(source, 'utf8'))));
