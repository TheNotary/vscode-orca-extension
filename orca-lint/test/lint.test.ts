import { describe, expect, it } from 'vitest';
import { lint } from '../src/lint.js';
import { OrcaSchema, PRESET_TYPES } from '../src/schema.js';
import { preset, schema, schemaText } from './helpers.js';

function rules(type: string, settings: Record<string, unknown>): string[] {
  return lint(preset(type, settings), schema).map(({ rule }) => rule);
}

describe('lint', () => {
  it.each(PRESET_TYPES)('accepts the default of every %s setting', (type) => {
    const settings: Record<string, unknown> = {};
    for (const key of schema.settingKeys(type)) {
      const setting = schema.setting(type, key) as { default?: unknown; 'x-orca-type'?: string };
      const value = setting.default;
      // The exporter writes the default of a list of enums as [""], which its own enum rejects.
      const isBroken = setting['x-orca-type'] === 'enums' && String(value) === '';
      if (schema.isLive(type, key) && value !== undefined && !isBroken) {
        settings[key] = value;
      }
    }
    expect(Object.keys(settings).length).toBeGreaterThan(100);
    expect(lint(preset(type, settings), schema)).toEqual([]);
  });

  it.each<[string, string, Record<string, unknown>, string[]]>([
    ['a number instead of a string', 'process', { layer_height: 0.2 }, ['invalid-value']],
    ['text instead of a number', 'process', { layer_height: 'thick' }, ['invalid-value']],
    ['a value that is not in the enum', 'process', { seam_position: 'nowhere' }, ['invalid-value']],
    ['too many values', 'process', { layer_height: ['0.2', '0.3'] }, ['invalid-value']],
    ['each invalid list item', 'machine', { retraction_length: ['0.8', 'x', 'y'] }, ['invalid-value', 'invalid-value']],
    ['a value above the maximum', 'process', { ironing_angle: '400' }, ['out-of-range']],
    ['a value below the minimum', 'process', { sparse_infill_density: '-5%' }, ['out-of-range']],
    ['a likely missing percent sign', 'process', { overhang_reverse_threshold: '50' }, ['suspicious-value']],
    ['an unknown setting', 'process', { made_up: '1' }, ['unknown-setting']],
    ['a setting of another preset type', 'process', { filament_type: ['PLA'] }, ['misplaced-setting']],
    ['a deprecated setting', 'process', { wall_filament: '1' }, ['deprecated-setting']],
    ['a deprecated value', 'process', { ironing_angle: '-1' }, ['deprecated-value']],
    ['a wrong number of values', 'machine', { nozzle_diameter: ['0.4'], extruder_offset: ['0x0', '1x0'] }, ['value-count']],
    ['a percentage of another setting', 'process', { overhang_reverse_threshold: '50%' }, []],
    ['a single value for several extruders', 'machine', { nozzle_diameter: ['0.4', '0.4'], extruder_offset: ['0x0'] }, []],
    ['a list whose length is set elsewhere', 'machine', { extruder_offset: ['0x0', '1x0'] }, []],
    ['a key named like an object member', 'process', { constructor: '1' }, ['unknown-setting']],
  ])('reports %s', (_name, type, settings, expected) => {
    expect(rules(type, settings)).toEqual(expected);
  });

  it('points at the offending text', () => {
    const text = preset('process', { layer_height: 'thick', made_up: '1' });
    expect(lint(text, schema).map(({ offset, length }) => text.slice(offset, offset + length))).toEqual([
      '"thick"',
      '"made_up"',
    ]);
  });

  it('ignores configured unknown keys by exact name', () => {
    const text = preset('filament', { metadata: 'custom', made_up: '1' });
    expect(lint(text, schema, { ignoreKeys: ['metadata'] }).map(({ rule }) => rule)).toEqual([
      'unknown-setting',
    ]);
    expect(lint(text, schema, { ignoreKeys: ['meta'] }).map(({ rule }) => rule)).toEqual([
      'unknown-setting',
      'unknown-setting',
    ]);
  });

  it.each([
    ['{"type": "process", "layer_height": }', ['syntax']],
    ['{"type": "process", // no\n "layer_height": "0.2"}', ['syntax']],
    ['', ['syntax']],
    ['[]', ['syntax']],
    ['{"name": "x"}', ['preset-type']],
    ['{"type": "printer"}', ['preset-type']],
    ['{"type": "process", "layer_height": "0.2", "layer_height": "0.3"}', ['duplicate-key']],
  ])('reports the structure of %s', (text, expected) => {
    expect(lint(text, schema).map(({ rule }) => rule)).toEqual(expected);
  });

  it('skips the schema itself', () => {
    expect(lint(schemaText, schema)).toEqual([]);
  });
});

describe('OrcaSchema', () => {
  it('describes settings', () => {
    expect(schema.describe('layer_height', 'process')).toContain('`layer_height`');
    expect(schema.describe('filament_type')).toContain('Filament material type');
    expect(schema.describe('wall_filament', 'process')).toContain('Deprecated');
    expect(schema.describe('made_up', 'process')).toBeUndefined();
  });

  it.each([
    ['{}', 'Not an OrcaSlicer preset schema'],
    ['null', 'Not an OrcaSlicer preset schema'],
    ['{"$id": "urn:orcaslicer:preset-schema", "x-orca-schema-version": 2}', 'Unsupported'],
    ['{"$id": "urn:orcaslicer:preset-schema", "x-orca-schema-version": 1}', 'incomplete'],
  ])('rejects %s', (text, message) => {
    expect(() => new OrcaSchema(text)).toThrow(message);
  });
});
