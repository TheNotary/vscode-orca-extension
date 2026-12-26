import { getNodeValue, printParseErrorCode, type Node } from 'jsonc-parser';
import { parsePreset, type Entry, type PresetDocument } from './document.js';
import { applyEdits, planFixes, type TextEdit } from './migrate.js';
import { PRESET_TYPES, type OrcaSchema, type PresetType, type SettingSchema } from './schema.js';

export type Severity = 'error' | 'warning';

export type Rule =
  | 'syntax'
  | 'duplicate-key'
  | 'preset-type'
  | 'unknown-setting'
  | 'misplaced-setting'
  | 'deprecated-setting'
  | 'deprecated-value'
  | 'invalid-value'
  | 'out-of-range'
  | 'suspicious-value'
  | 'value-count';

export interface Problem {
  rule: Rule;
  severity: Severity;
  message: string;
  offset: number;
  length: number;
  /** Present when the problem can be fixed deterministically. */
  fix?: TextEdit[];
}

export interface LintOptions {
  ignoreKeys?: readonly string[];
}

const NUMBER = /^\s*-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*(%?)\s*$/i;

export function lint(text: string, schema: OrcaSchema, options: LintOptions = {}): Problem[] {
  const document = parsePreset(text);
  if (document.isSchema) {
    return [];
  }

  const problems: Problem[] = document.errors.map(({ error, offset, length }) => ({
    rule: 'syntax',
    severity: 'error',
    message: `Invalid JSON: ${printParseErrorCode(error)}.`,
    offset,
    length,
  }));

  if (document.root?.type !== 'object') {
    if (problems.length === 0) {
      problems.push(problem('syntax', 'error', 'A preset is a JSON object.', document.root));
    }
    return problems;
  }

  const seen = new Set<string>();
  for (const { key, keyNode } of document.entries) {
    if (seen.has(key)) {
      problems.push(problem('duplicate-key', 'error', `"${key}" is already set in this file.`, keyNode));
    }
    seen.add(key);
  }

  const { type } = document;
  if (!type) {
    const entry = document.entries.find(({ key }) => key === 'type');
    problems.push(
      entry
        ? problem('preset-type', 'error', schema.typeErrorMessage, entry.valueNode ?? entry.keyNode)
        : {
            rule: 'preset-type',
            severity: 'warning',
            message: `Missing "type", so the settings were not checked. Expected one of: ${PRESET_TYPES.join(', ')}.`,
            offset: document.root.offset,
            length: 1,
          },
    );
    return sort(problems);
  }

  const plan = planFixes(document, schema);
  for (const entry of document.entries) {
    const found = lintEntry(entry, type, document, schema, options);
    const fix = plan.entries.get(entry.index);
    // One fix covers the whole entry, so it goes with every deprecation reported on it.
    for (const item of found) {
      if (item.rule === 'deprecated-setting' || item.rule === 'deprecated-value') {
        if (fix?.blocked) {
          item.message += ` Not fixed automatically: ${fix.blocked}`;
        } else if (fix && fix.edits.length > 0) {
          item.fix = fix.edits;
        }
      }
    }
    if (fix && fix.edits.length > 0 && !found.some((item) => item.fix)) {
      found.push({
        ...problem('deprecated-value', 'warning', `OrcaSlicer reads this "${entry.key}" value as a newer one.`, entry.valueNode),
        fix: fix.edits,
      });
    }
    problems.push(...found);
  }
  return sort(problems);
}

/** The edits that fix everything that can be fixed deterministically. */
export function fixEdits(text: string, schema: OrcaSchema): TextEdit[] {
  return planFixes(parsePreset(text), schema).all;
}

/** Applies `fixEdits` and leaves the rest of the text alone. */
export function fix(text: string, schema: OrcaSchema): string {
  return applyEdits(text, fixEdits(text, schema));
}

function lintEntry(
  entry: Entry,
  type: PresetType,
  document: PresetDocument,
  schema: OrcaSchema,
  options: LintOptions,
): Problem[] {
  const { key, keyNode, valueNode } = entry;
  const setting = schema.setting(type, key);
  if (!setting) {
    if (options.ignoreKeys?.includes(key)) {
      return [];
    }
    return [problem('unknown-setting', 'warning', `${schema.unknownMessage(type)} ("${key}")`, keyNode)];
  }
  if (setting['x-orca-misplaced']) {
    return [problem('misplaced-setting', 'warning', setting.errorMessage ?? 'Misplaced setting.', keyNode)];
  }
  if (setting.deprecated) {
    return [problem('deprecated-setting', 'warning', setting.deprecationMessage ?? 'Deprecated.', keyNode)];
  }
  if (!valueNode) {
    return [];
  }
  return [
    ...lintValues(valueNode, setting, schema),
    ...lintCount(entry, setting, document, schema),
  ];
}

function lintValues(valueNode: Node, setting: SettingSchema, schema: OrcaSchema): Problem[] {
  const problems: Problem[] = [];
  const single = setting.anyOf?.find((option) => option.type !== 'array') ?? setting;
  const item = setting.items ?? setting.anyOf?.find((option) => option.type === 'array')?.items ?? single;
  const isArray = valueNode.type === 'array';
  const parts = isArray ? (valueNode.children ?? []) : [valueNode];

  if (!schema.accepts(setting, getNodeValue(valueNode))) {
    const partSchema = isArray ? item : setting;
    const invalid = parts.filter((part) => !schema.accepts(partSchema, getNodeValue(part)));
    const message =
      isArray && invalid.length === 0
        ? parts.length === 0
          ? 'Expected a value.'
          : 'Expected a single value.'
        : expectation(isArray ? item : single);
    for (const node of invalid.length > 0 ? invalid : [valueNode]) {
      problems.push(problem('invalid-value', 'error', message, node));
    }
    return problems;
  }

  for (const part of parts) {
    if (part.type !== 'string') {
      continue;
    }
    const text = part.value as string;
    const deprecation = findDeprecation(isArray ? item : setting, text, schema);
    if (deprecation) {
      problems.push(problem('deprecated-value', 'warning', deprecation, part));
      continue;
    }
    const separator = setting['x-orca-separator'];
    for (const value of separator ? text.split(separator) : [text]) {
      const range = checkRange(value, setting);
      if (range) {
        problems.push(problem(range.rule, range.severity, range.message, part));
        break;
      }
    }
  }
  return problems;
}

function expectation(schema: SettingSchema): string {
  const options = [schema, ...(schema.anyOf ?? []), ...(schema.items ? [schema.items] : [])];
  const values = options.find((option) => option.enum)?.enum;
  if (values) {
    return `Expected one of: ${values.map((value) => JSON.stringify(value)).join(', ')}.`;
  }
  return (
    options.find((option) => option.patternErrorMessage)?.patternErrorMessage ??
    'Expected a string, such as "1".'
  );
}

function findDeprecation(
  setting: SettingSchema,
  value: string,
  schema: OrcaSchema,
): string | undefined {
  for (const rule of setting.allOf ?? []) {
    if (rule.if && rule.then?.deprecated && schema.accepts(rule.if, value)) {
      return rule.then.deprecationMessage ?? 'Deprecated value.';
    }
  }
  for (const option of setting.anyOf ?? []) {
    const found = option.type === 'array' ? undefined : findDeprecation(option, value, schema);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function checkRange(
  text: string,
  setting: SettingSchema,
): Pick<Problem, 'rule' | 'severity' | 'message'> | undefined {
  const type = setting['x-orca-type'] ?? '';
  const match = /^(?:float|int|percent)/.test(type) ? NUMBER.exec(text) : null;
  if (!match) {
    return undefined;
  }
  const value = Number.parseFloat(text);
  const unit = setting['x-orca-unit'] ? ` ${setting['x-orca-unit']}` : '';
  const { 'x-orca-min': min, 'x-orca-max': max, 'x-orca-max-literal': maxLiteral } = setting;
  // A percentage of another setting is not in the unit that the maximum is given in.
  const isRelative = match[1] === '%' && /^floats?-or-percents?$/.test(type);

  if (min !== undefined && value < min) {
    return { rule: 'out-of-range', severity: 'error', message: `${text.trim()} is below the minimum of ${min}${unit}.` };
  }
  if (max !== undefined && !isRelative && value > max) {
    return { rule: 'out-of-range', severity: 'error', message: `${text.trim()} is above the maximum of ${max}${unit}.` };
  }
  if (maxLiteral !== undefined && match[1] !== '%' && value > maxLiteral) {
    return {
      rule: 'suspicious-value',
      severity: 'warning',
      message: `${text.trim()} is unusually large. Did you mean ${text.trim()}%?`,
    };
  }
  return undefined;
}

function lintCount(
  entry: Entry,
  setting: SettingSchema,
  document: PresetDocument,
  schema: OrcaSchema,
): Problem[] {
  const cardinality = schema.cardinality(setting['x-orca-cardinality'] ?? '');
  if (!cardinality?.count_key || cardinality.count_key === entry.key) {
    return [];
  }
  const counter = document.entries.find(({ key }) => key === cardinality.count_key);
  const actual = Array.isArray(entry.value) ? entry.value.length : 0;
  // OrcaSlicer repeats a single value, and the count may come from an inherited preset.
  if (!counter || !Array.isArray(counter.value) || actual < 2) {
    return [];
  }
  const expected = counter.value.length * (cardinality.stride ?? 1);
  return actual === expected
    ? []
    : [
        problem(
          'value-count',
          'warning',
          `Expected ${expected} value${expected === 1 ? '' : 's'}, found ${actual}. ${cardinality.description}`,
          entry.valueNode,
        ),
      ];
}

function problem(rule: Rule, severity: Severity, message: string, node: Node | undefined): Problem {
  return { rule, severity, message, offset: node?.offset ?? 0, length: node?.length ?? 0 };
}

function sort(problems: Problem[]): Problem[] {
  return problems.sort((a, b) => a.offset - b.offset);
}
