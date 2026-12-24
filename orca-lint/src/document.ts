import { getNodeValue, parseTree, type Node, type ParseError } from 'jsonc-parser';
import { isPresetType, SCHEMA_ID, type PresetType } from './schema.js';

export interface Entry {
  index: number;
  key: string;
  value: unknown;
  node: Node;
  keyNode: Node;
  /** Missing while the user is still typing the value. */
  valueNode: Node | undefined;
}

export interface PresetDocument {
  text: string;
  root: Node | undefined;
  errors: ParseError[];
  entries: Entry[];
  /** Keys that appear more than once. */
  duplicates: Set<string>;
  type: PresetType | undefined;
  /** True for the exported schema itself, which is not a preset. */
  isSchema: boolean;
}

export function parsePreset(source: string): PresetDocument {
  // A byte order mark is replaced, not removed, so that offsets still match the source.
  const text = source.startsWith('\uFEFF') ? ` ${source.slice(1)}` : source;
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  const entries: Entry[] = [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();

  for (const node of root?.type === 'object' ? (root.children ?? []) : []) {
    const [keyNode, valueNode] = node.children ?? [];
    if (!keyNode) {
      continue;
    }
    const key = keyNode.value as string;
    if (seen.has(key)) {
      duplicates.add(key);
    }
    seen.add(key);
    entries.push({
      index: entries.length,
      key,
      value: valueNode && getNodeValue(valueNode),
      node,
      keyNode,
      valueNode,
    });
  }

  const type = entries.find((entry) => entry.key === 'type')?.value;
  return {
    text,
    root,
    errors,
    entries,
    duplicates,
    type: isPresetType(type) ? type : undefined,
    isSchema: entries.some((entry) => entry.key === '$id' && entry.value === SCHEMA_ID),
  };
}
