import { describe, expect, it } from 'vitest';
import { fix, lint } from '../src/lint.js';
import { PRESET_TYPES, type Migration, type PresetType } from '../src/schema.js';
import { preset, schema } from './helpers.js';

function fixed(type: PresetType, settings: Record<string, unknown>): Record<string, unknown> {
  const text = fix(preset(type, settings), schema);
  expect(fix(text, schema)).toBe(text);
  const { type: _type, name: _name, ...rest } = JSON.parse(text) as Record<string, unknown>;
  return rest;
}

function triggerValue(migration: Migration): string {
  if (migration.when) {
    return migration.when.op === 'not-equals' ? 'something' : migration.when.value;
  }
  return migration.values?.[0]?.from ?? '7';
}

/** Every migration with a preset type and key that it applies to. */
const cases = schema.migrations
  .filter(({ action }) => action !== 'rename-listed-keys')
  .flatMap((migration) => {
    const keys = migration.prefix
      ? [...new Set(PRESET_TYPES.flatMap((type) => schema.settingKeys(type)))].filter((key) =>
          key.startsWith(migration.keys[0]!),
        )
      : migration.keys;
    return keys.flatMap((key) =>
      PRESET_TYPES.filter(
        (type) =>
          !schema.setting(type, key)?.['x-orca-misplaced'] &&
          (!migration.preset_types || migration.preset_types.includes(type)) &&
          (schema.setting(type, key) ||
            !PRESET_TYPES.some((other) => schema.setting(other, key))),
      ).map((type) => ({ id: migration.id, type, key, migration })),
    );
  });

describe('every migration in the schema', () => {
  it('is covered by a case', () => {
    const covered = new Set(cases.map(({ id }) => id));
    expect(schema.migrations.filter(({ id }) => !covered.has(id)).map(({ id }) => id)).toEqual([36]);
  });

  it.each(cases)('$id: $type $key', ({ type, key, migration }) => {
    const value = triggerValue(migration);
    const text = preset(type, { [key]: value });
    const problems = lint(text, schema);
    const after = fix(text, schema);

    if (problems.some(({ message }) => message.includes('Not fixed automatically'))) {
      // Only the names that no preset type has can lead nowhere.
      expect(schema.setting(type, key)).toBeUndefined();
      expect(after).toBe(text);
      return;
    }
    if (after === text) {
      expect(schema.isLive(type, migration.to ?? key)).toBe(false);
      return;
    }
    expect(fix(after, schema)).toBe(after);
    expect(problems.some((problem) => problem.fix)).toBe(true);
    expect(
      lint(after, schema).filter(({ rule }) => rule.startsWith('deprecated')),
    ).toEqual([]);
    if (migration.action === 'remove') {
      expect(JSON.parse(after)).not.toHaveProperty([key]);
    }
  });
});

describe('fix', () => {
  it.each<[string, PresetType, Record<string, unknown>, Record<string, unknown>]>([
    ['renames', 'process', { enable_wipe_tower: '1' }, { enable_prime_tower: '1' }],
    ['renames and maps the value', 'process', { wall_filament: '1' }, { outer_wall_filament_id: '0' }],
    ['keeps other values when renaming', 'process', { wall_filament: '2' }, { outer_wall_filament_id: '2' }],
    ['keeps the array form', 'process', { support_base_pattern: ['none'] }, { support_base_pattern: ['hollow'] }],
    [
      'splits one setting into two',
      'process',
      { wall_infill_order: 'infill/outer wall/inner wall' },
      { wall_sequence: 'outer wall/inner wall', is_infill_first: '1' },
    ],
    [
      'maps when no condition matches',
      'process',
      { wall_infill_order: 'inner wall/outer wall/infill' },
      { wall_sequence: 'inner wall/outer wall' },
    ],
    ['renames on a condition', 'process', { top_one_wall_type: 'all top' }, { only_one_wall_top: '1' }],
    ['removes when the condition fails', 'process', { top_one_wall_type: 'none' }, {}],
    ['follows a chain', 'process', { ironing_direction: '-1' }, { ironing_angle: '0' }],
    ['ignores case where OrcaSlicer does', 'process', { enable_arc_fitting: 'TRUE' }, { enable_arc_fitting: 'enabled' }],
    ['renames by prefix', 'machine', { ixex_gantry_count: '2' }, { imex_gantry_count: '2' }],
    [
      'replaces in every list item',
      'machine',
      { printer_extruder_variant: ['Direct Drive Normal', 'Direct Drive Big Traffic'] },
      { printer_extruder_variant: ['Direct Drive Standard', 'Direct Drive High Flow'] },
    ],
    ['maps list items', 'filament', { filament_type: ['PLA', 'ASA-Aero'] }, { filament_type: ['PLA', 'ASA-AERO'] }],
    ['maps items of a serialized list', 'filament', { filament_type: 'PLA;"ASA-Aero"' }, { filament_type: 'PLA;"ASA-AERO"' }],
    [
      'renames listed keys',
      'process',
      { different_settings_to_system: ['wall_filament;layer_height', ''] },
      { different_settings_to_system: ['outer_wall_filament_id;layer_height', ''] },
    ],
    ['renames plugins', 'machine', { plugins: ['a;b;c'] }, { printer_plugins: ['a;b;c'] }],
    ['drops a setting that agrees with its replacement', 'process', { enable_wipe_tower: '1', enable_prime_tower: ['1'] }, { enable_prime_tower: ['1'] }],
    ['merges old names that agree', 'process', { wall_filament: '2', perimeter_extruder: '2' }, { outer_wall_filament_id: '2' }],
  ])('%s', (_name, type, before, after) => {
    expect(fixed(type, before)).toEqual(after);
  });

  it.each<[string, PresetType, Record<string, unknown>]>([
    ['the replacement has another value', 'process', { enable_wipe_tower: '1', enable_prime_tower: '0' }],
    ['two old names disagree', 'process', { wall_filament: '2', perimeter_extruder: '3' }],
    ['a second setting would be overwritten', 'process', { wall_infill_order: 'infill/outer wall/inner wall', is_infill_first: '0' }],
    ['plugins would replace the inherited ones', 'machine', { inherits: 'Base', plugins: ['a;b;c'] }],
  ])('changes nothing when %s', (_name, type, settings) => {
    expect(fixed(type, settings)).toEqual(settings);
    const [first] = lint(preset(type, settings), schema);
    expect(first?.fix).toBeUndefined();
    expect(first?.message).toContain('Not fixed automatically');
  });

  it('leaves unknown and misplaced settings alone', () => {
    const settings = { made_up: '1', filament_type: ['ASA-Aero'] };
    expect(fixed('process', settings)).toEqual(settings);
  });

  it('does not touch files with syntax errors or without a type', () => {
    for (const text of ['{"type": "process", "wall_filament": "1",}', '{"wall_filament": "1"}']) {
      expect(fix(text, schema)).toBe(text);
    }
  });

  it('preserves formatting', () => {
    const before = '{\r\n\t"type" : "process",\r\n\t"wall_infill_order":  "infill/inner wall/outer wall",\r\n\t"layer_height": "0.2"\r\n}\r\n';
    expect(fix(before, schema)).toBe(
      '{\r\n\t"type" : "process",\r\n\t"wall_sequence":  "inner wall/outer wall",\r\n\t"is_infill_first": "1",\r\n\t"layer_height": "0.2"\r\n}\r\n',
    );
  });

  it('keeps a byte order mark', () => {
    expect(fix('\uFEFF{"type": "process", "wall_filament": "2"}', schema)).toBe(
      '\uFEFF{"type": "process", "outer_wall_filament_id": "2"}',
    );
  });

  it('removes entries at any position without breaking the JSON', () => {
    const removable = ['anisotropic_surfaces', 'top_one_wall_type', 'prime_tower_rib_wall'];
    const entries = ['"type": "process"', ...removable.map((key) => `"${key}": "none"`)];
    for (let i = 0; i < entries.length; i++) {
      const rotated = [...entries.slice(i), ...entries.slice(0, i)];
      const after = fix(`{\n  ${rotated.join(',\n  ')}\n}`, schema);
      expect(after).toBe('{\n  "type": "process"\n}');
    }
  });
});
