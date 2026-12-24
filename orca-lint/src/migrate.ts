import type { Entry, PresetDocument } from './document.js';
import type { Migration, OrcaSchema, PresetType } from './schema.js';

export interface TextEdit {
  offset: number;
  length: number;
  text: string;
}

export interface EntryFix {
  /** Edits that fix this entry alone. */
  edits: TextEdit[];
  /** Why the entry needs migrating but cannot be fixed safely. */
  blocked?: string;
}

export interface FixPlan {
  /** The entries that need a migration, by index. */
  entries: Map<number, EntryFix>;
  /** Edits that fix every fixable entry together. */
  all: TextEdit[];
}

interface Outcome {
  entry: Entry;
  key: string;
  value: unknown;
  removed: boolean;
  changed: boolean;
  alsoSet: { key: string; value: string }[];
  blocked?: string;
}

/** Longer than any chain of migrations; stops a schema whose migrations form a loop. */
const MAX_PASSES = 20;

/** Applies the schema's migrations, as OrcaSlicer does when it loads a preset. */
export function planFixes(document: PresetDocument, schema: OrcaSchema): FixPlan {
  const plan: FixPlan = { entries: new Map(), all: [] };
  const { type } = document;
  if (!type || document.isSchema || document.errors.length > 0) {
    return plan;
  }

  const outcomes = document.entries.map((entry) => migrate(entry, type, document, schema));
  resolveConflicts(outcomes);

  const removed = new Set(
    outcomes
      .filter((o) => o.removed && !o.blocked && o.alsoSet.length === 0)
      .map((o) => o.entry.index),
  );
  for (const outcome of outcomes) {
    const { index } = outcome.entry;
    if (outcome.blocked) {
      plan.entries.set(index, { edits: [], blocked: outcome.blocked });
    } else if (outcome.changed) {
      plan.entries.set(index, { edits: toEdits(outcome, document, new Set([index])) });
      plan.all.push(...toEdits(outcome, document, removed));
    }
  }
  return plan;
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  let result = text;
  for (const edit of [...edits].sort((a, b) => b.offset - a.offset || b.length - a.length)) {
    result = result.slice(0, edit.offset) + edit.text + result.slice(edit.offset + edit.length);
  }
  return result;
}

function unchanged(entry: Entry): Outcome {
  return { entry, key: entry.key, value: entry.value, removed: false, changed: false, alsoSet: [] };
}

function migrate(
  entry: Entry,
  type: PresetType,
  document: PresetDocument,
  schema: OrcaSchema,
): Outcome {
  const outcome = unchanged(entry);
  if (!entry.valueNode || schema.setting(type, entry.key)?.['x-orca-misplaced']) {
    return outcome;
  }

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let progressed = false;
    for (const migration of schema.migrations) {
      if (migration.preset_types && !migration.preset_types.includes(type)) {
        continue;
      }
      if (applyMigration(outcome, migration, type, document, schema)) {
        progressed = true;
        outcome.changed = true;
      }
      if (outcome.removed || outcome.blocked) {
        break;
      }
    }
    if (!progressed || outcome.removed || outcome.blocked) {
      break;
    }
  }

  if (outcome.changed && !outcome.blocked) {
    if (document.duplicates.has(entry.key)) {
      outcome.blocked = `"${entry.key}" is set more than once.`;
    } else if (!outcome.removed && outcome.key !== entry.key && !schema.isLive(type, outcome.key)) {
      outcome.blocked = `"${outcome.key}" is not a ${type} setting.`;
    }
  }
  return outcome;
}

function applyMigration(
  outcome: Outcome,
  migration: Migration,
  type: PresetType,
  document: PresetDocument,
  schema: OrcaSchema,
): boolean {
  const prefix = migration.prefix
    ? migration.keys.find((key) => outcome.key.startsWith(key))
    : undefined;
  if (prefix === undefined && (migration.prefix || !migration.keys.includes(outcome.key))) {
    return false;
  }

  const separator = schema.setting(type, outcome.key)?.['x-orca-separator'] ?? ';';
  // OrcaSlicer migrates the serialized setting, so a list is compared as a whole.
  const serialized = serialize(outcome.value, separator);
  if (migration.when && (serialized === undefined || !matches(migration.when, serialized))) {
    return false;
  }

  switch (migration.action) {
    case 'remove':
      outcome.removed = true;
      return true;

    case 'rename': {
      if (migration.merge && isNonEmpty(document, 'inherits')) {
        outcome.blocked = `OrcaSlicer adds these values to the inherited ones, and "${migration.to}" would replace them.`;
        return true;
      }
      outcome.key = migration.to! + (prefix === undefined ? '' : outcome.key.slice(prefix.length));
      setValue(outcome, migration, serialized);
      outcome.alsoSet.push(...(migration.also_set ?? []));
      return true;
    }

    case 'set-value': {
      if (!setValue(outcome, migration, serialized)) {
        return false;
      }
      outcome.alsoSet.push(...(migration.also_set ?? []));
      return true;
    }

    case 'replace-substrings':
      return mapStrings(outcome, (item) =>
        (migration.values ?? []).reduce((text, { from, to }) => text.replaceAll(from, to), item),
      );

    case 'map-list-items':
      return mapStrings(outcome, (item) =>
        mapList(item, separator, (part) => migration.values?.find((v) => v.from === part)?.to ?? part),
      );

    case 'rename-listed-keys':
      return mapStrings(outcome, (item) => mapList(item, ';', (key) => renameKey(key, type, schema)));
  }
}

function setValue(outcome: Outcome, migration: Migration, serialized: string | undefined): boolean {
  const fold = (text: string) => (migration.ignore_case ? text.toLowerCase() : text);
  const next =
    migration.set ??
    (serialized === undefined
      ? undefined
      : migration.values?.find((v) => fold(v.from) === fold(serialized))?.to);
  if (next === undefined || next === serialized) {
    return false;
  }
  outcome.value = Array.isArray(outcome.value) ? [next] : next;
  return true;
}

function mapStrings(outcome: Outcome, map: (item: string) => string): boolean {
  const mapItem = (item: unknown) => (typeof item === 'string' ? map(item) : item);
  const next = Array.isArray(outcome.value) ? outcome.value.map(mapItem) : mapItem(outcome.value);
  if (isSame(next, outcome.value)) {
    return false;
  }
  outcome.value = next;
  return true;
}

function mapList(text: string, separator: string, map: (part: string) => string): string {
  return text
    .split(separator)
    .map((part) => {
      const [, open, content, close] = /^("?)(.*?)("?)$/s.exec(part)!;
      return open! + map(content!) + close!;
    })
    .join(separator);
}

/** Follows the renames that apply to a key whatever its value is. */
function renameKey(key: string, type: PresetType, schema: OrcaSchema): string {
  let current = key;
  for (const migration of schema.migrations) {
    if (
      migration.action === 'rename' &&
      !migration.when &&
      !migration.merge &&
      (!migration.preset_types || migration.preset_types.includes(type))
    ) {
      const match = migration.keys.find((k) =>
        migration.prefix ? current.startsWith(k) : current === k,
      );
      if (match !== undefined) {
        current = migration.to! + current.slice(match.length);
      }
    }
  }
  return current;
}

function matches(when: NonNullable<Migration['when']>, value: string): boolean {
  switch (when.op) {
    case 'contains':
      return value.includes(when.value);
    case 'equals':
      return value === when.value;
    case 'not-equals':
      return value !== when.value;
    case 'starts-with':
      return value.startsWith(when.value);
  }
}

function serialize(value: unknown, separator: string): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value.join(separator)
    : undefined;
}

function isNonEmpty(document: PresetDocument, key: string): boolean {
  const value = document.entries.find((entry) => entry.key === key)?.value;
  return value !== undefined && value !== '';
}

/** Compares values the way OrcaSlicer reads them: "1" and ["1"] are the same. */
function isSame(a: unknown, b: unknown): boolean {
  const normalize = (value: unknown) =>
    JSON.stringify(Array.isArray(value) && value.length === 1 ? value[0] : value);
  return normalize(a) === normalize(b);
}

/**
 * Two entries can end up setting the same key. When they agree, one of them goes; when they
 * don't, choosing one would be a guess, so none of the migrated entries is touched.
 */
function resolveConflicts(outcomes: Outcome[]): void {
  let settled = false;
  while (!settled) {
    settled = true;
    const claims = new Map<string, { value: unknown; outcome: Outcome; moved: boolean }[]>();
    const claim = (key: string, value: unknown, outcome: Outcome, moved: boolean) =>
      claims.set(key, [...(claims.get(key) ?? []), { value, outcome, moved }]);

    for (const outcome of outcomes) {
      if (outcome.blocked) {
        claim(outcome.entry.key, outcome.entry.value, outcome, false);
      } else if (!outcome.removed) {
        claim(outcome.key, outcome.value, outcome, outcome.key !== outcome.entry.key);
        for (const extra of outcome.alsoSet) {
          claim(extra.key, extra.value, outcome, true);
        }
      }
    }

    for (const [key, claimants] of claims) {
      if (claimants.every(({ value }) => isSame(value, claimants[0]!.value))) {
        continue;
      }
      for (const { outcome, moved } of claimants) {
        if (moved && !outcome.blocked) {
          outcome.blocked = `"${key}" would get two different values.`;
          settled = false;
        }
      }
    }
  }

  const taken = new Set(
    outcomes.filter((o) => !o.removed && (o.blocked || o.key === o.entry.key)).map((o) => o.entry.key),
  );
  for (const outcome of outcomes) {
    if (outcome.blocked || outcome.removed) {
      continue;
    }
    if (outcome.key !== outcome.entry.key) {
      if (taken.has(outcome.key)) {
        outcome.removed = true;
      }
      taken.add(outcome.key);
    }
  }
  for (const outcome of outcomes) {
    if (!outcome.blocked) {
      outcome.alsoSet = outcome.alsoSet.filter(({ key }) => !taken.has(key) && taken.add(key));
    }
  }
}

function toEdits(outcome: Outcome, document: PresetDocument, removed: Set<number>): TextEdit[] {
  const { entry } = outcome;
  const { text, entries } = document;
  const edits: TextEdit[] = [];
  const added = outcome.alsoSet.map(
    ({ key, value }) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`,
  );
  const start = entry.node.offset;
  const end = start + entry.node.length;

  if (outcome.removed) {
    if (added.length > 0) {
      return [{ offset: start, length: entry.node.length, text: added.join(separatorBefore(text, start)) }];
    }
    const previous = entries[entry.index - 1];
    const next = entries[entry.index + 1];
    const keepsEarlierEntry = entries.some((e) => e.index < entry.index && !removed.has(e.index));
    if (previous && keepsEarlierEntry) {
      const from = previous.node.offset + previous.node.length;
      return [{ offset: from, length: end - from, text: '' }];
    }
    return [{ offset: start, length: (next?.node.offset ?? end) - start, text: '' }];
  }

  if (outcome.key !== entry.key) {
    const { offset, length } = entry.keyNode;
    edits.push({ offset, length, text: JSON.stringify(outcome.key) });
  }
  edits.push(...valueEdits(outcome));
  if (added.length > 0) {
    const separator = separatorBefore(text, start);
    edits.push({ offset: end, length: 0, text: added.map((item) => separator + item).join('') });
  }
  return edits;
}

function valueEdits({ entry, value }: Outcome): TextEdit[] {
  const node = entry.valueNode!;
  if (JSON.stringify(value) === JSON.stringify(entry.value)) {
    return [];
  }
  const items = node.children;
  if (Array.isArray(value) && Array.isArray(entry.value) && items?.length === value.length) {
    return items.flatMap((item, i) =>
      JSON.stringify(value[i]) === JSON.stringify((entry.value as unknown[])[i])
        ? []
        : [{ offset: item.offset, length: item.length, text: JSON.stringify(value[i]) }],
    );
  }
  return [{ offset: node.offset, length: node.length, text: JSON.stringify(value) }];
}

/** A comma followed by the whitespace that precedes the entry, so new entries line up with it. */
function separatorBefore(text: string, offset: number): string {
  return `,${/\s*$/.exec(text.slice(0, offset))![0]}`;
}
