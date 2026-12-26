# orca-lint

Checks and fixes OrcaSlicer preset files (process, filament and machine).

```
npm install --global orca-lint
```

### Quick Reference

```
  orca-lint                       Checks orca-*.json and mat-*.json in this directory and below
  orca-lint <paths or globs...>   Checks these files instead
  orca-lint --fix                 Fixes what can be fixed deterministically
  orca-lint --format json         Prints the problems as JSON
  orca-lint --schema <file>       Uses this schema file
  orca-lint --slicer-path <file>  Uses this OrcaSlicer executable
  orca-lint --refresh-schema      Exports the schema from OrcaSlicer again
  orca-lint --help                Shows all options
```

Exit codes: `0` no errors (there may be warnings), `1` at least one error, `2` orca-lint could not run.

### Schema

The schema comes from the installed OrcaSlicer, through `orca-slicer --export-preset-schema`, and is cached until the executable changes. When OrcaSlicer is missing or cannot export it, orca-lint warns and uses the schema it ships with. A failed export is not tried again until `--refresh-schema`.

### Fixes

`--fix` applies the migrations that OrcaSlicer itself applies when it loads a preset: renamed settings, removed settings, and values with a new spelling. It keeps the file's formatting. It leaves a setting alone, and says why, when the fix would be a guess, such as when the old and the new name are both set to different values. Unknown and misplaced settings are only reported.

### Configuration

`.orcalintrc.json` in the current directory replaces the default globs:

```json
{
  "include": ["profiles/**/*.json"],
  "exclude": ["**/node_modules/**"]
}
```

Unknown preset keys can be allowed by exact name with `ignoreKeys`:

```json
{
  "ignoreKeys": ["metadata"]
}
```

The same project configuration is used by the VS Code extension. Ignored keys
only skip the `unknown-setting` warning; other diagnostics still apply.

### Library

```js
import { fix, lint, loadSchema } from 'orca-lint';

const { schema } = await loadSchema();
const problems = lint(text, schema);
const fixed = fix(text, schema);
```
