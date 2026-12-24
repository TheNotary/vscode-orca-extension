import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

export const SCHEMA_ID = 'urn:orcaslicer:preset-schema';
const SUPPORTED_SCHEMA_VERSION = 1;

export const PRESET_TYPES = ['process', 'filament', 'machine'] as const;
export type PresetType = (typeof PRESET_TYPES)[number];

/** The subset of JSON Schema, plus OrcaSlicer's extensions, that describes one setting. */
export interface SettingSchema {
  type?: string | string[];
  enum?: string[];
  pattern?: string;
  patternErrorMessage?: string;
  errorMessage?: string;
  anyOf?: SettingSchema[];
  allOf?: SettingSchema[];
  if?: SettingSchema;
  then?: SettingSchema;
  items?: SettingSchema;
  title?: string;
  description?: string;
  markdownDescription?: string;
  deprecated?: boolean;
  deprecationMessage?: string;
  'x-orca-type'?: string;
  'x-orca-separator'?: string;
  'x-orca-cardinality'?: string;
  'x-orca-min'?: number;
  'x-orca-max'?: number;
  'x-orca-max-literal'?: number;
  'x-orca-ratio-over'?: string;
  'x-orca-unit'?: string;
  'x-orca-metadata'?: boolean;
  'x-orca-misplaced'?: boolean;
}

export interface Migration {
  id: number;
  action:
    | 'rename'
    | 'remove'
    | 'set-value'
    | 'replace-substrings'
    | 'map-list-items'
    | 'rename-listed-keys';
  keys: string[];
  to?: string;
  values?: { from: string; to: string }[];
  when?: { op: 'contains' | 'equals' | 'not-equals' | 'starts-with'; value: string };
  set?: string;
  also_set?: { key: string; value: string }[];
  ignore_case?: boolean;
  prefix?: boolean;
  preset_types?: PresetType[];
  merge?: boolean;
}

export interface Cardinality {
  description: string;
  count_key?: string;
  stride?: number;
}

interface TypeDefinition {
  properties: Record<string, SettingSchema>;
  additionalProperties: SettingSchema;
}

interface RawSchema {
  $id: string;
  'x-orca-app-version': string;
  'x-orca-schema-version': number;
  'x-orca-cardinalities': Record<string, Cardinality>;
  'x-orca-migrations': Migration[];
  properties: { type: SettingSchema };
  $defs: Record<PresetType, TypeDefinition>;
}

export class OrcaSchema {
  readonly appVersion: string;
  readonly migrations: readonly Migration[];
  readonly typeErrorMessage: string;
  readonly #raw: RawSchema;
  readonly #ajv = new Ajv2020({ strict: false });
  readonly #validators = new Map<SettingSchema, ValidateFunction>();

  /** Throws when the text is not a preset schema this version understands. */
  constructor(text: string) {
    const raw = JSON.parse(text) as RawSchema | null;
    if (raw?.$id !== SCHEMA_ID) {
      throw new Error(`Not an OrcaSlicer preset schema: expected $id "${SCHEMA_ID}".`);
    }
    if (raw['x-orca-schema-version'] !== SUPPORTED_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported preset schema version ${raw['x-orca-schema-version']}; this version of orca-lint reads version ${SUPPORTED_SCHEMA_VERSION}.`,
      );
    }
    if (
      !Array.isArray(raw['x-orca-migrations']) ||
      !raw['x-orca-cardinalities'] ||
      !PRESET_TYPES.every((type) => raw.$defs?.[type]?.properties)
    ) {
      throw new Error('The OrcaSlicer preset schema is incomplete.');
    }
    this.#raw = raw;
    this.appVersion = raw['x-orca-app-version'];
    this.migrations = [...raw['x-orca-migrations']].sort((a, b) => a.id - b.id);
    this.typeErrorMessage =
      raw.properties?.type?.errorMessage ?? `Expected one of: ${PRESET_TYPES.join(', ')}.`;
  }

  setting(type: PresetType, key: string): SettingSchema | undefined {
    const { properties } = this.#raw.$defs[type];
    return Object.hasOwn(properties, key) ? properties[key] : undefined;
  }

  settingKeys(type: PresetType): string[] {
    return Object.keys(this.#raw.$defs[type].properties);
  }

  /** Whether OrcaSlicer reads this key in this kind of preset under its current name. */
  isLive(type: PresetType, key: string): boolean {
    const setting = this.setting(type, key);
    return setting !== undefined && !setting.deprecated && !setting['x-orca-misplaced'];
  }

  unknownMessage(type: PresetType): string {
    return this.#raw.$defs[type].additionalProperties?.errorMessage ?? 'Unknown setting.';
  }

  cardinality(name: string): Cardinality | undefined {
    return this.#raw['x-orca-cardinalities'][name];
  }

  accepts(schema: SettingSchema, value: unknown): boolean {
    let validate = this.#validators.get(schema);
    if (!validate) {
      validate = this.#ajv.compile(schema);
      this.#validators.set(schema, validate);
    }
    return validate(value) === true;
  }

  /** Markdown that explains a setting. Without a type, the first preset type that has it wins. */
  describe(key: string, type?: PresetType): string | undefined {
    const types = type ? [type] : PRESET_TYPES.filter((t) => !this.setting(t, key)?.['x-orca-misplaced']);
    for (const candidate of types) {
      const setting = this.setting(candidate, key);
      if (setting) {
        return setting.markdownDescription ?? setting.description ?? setting.title;
      }
    }
    return undefined;
  }
}

export function isPresetType(value: unknown): value is PresetType {
  return PRESET_TYPES.includes(value as PresetType);
}
