# Orca Lint

Review OrcaSlicer presets as code.

- Marks invalid, unknown, misplaced and deprecated settings, with migration notes.
- Describes a setting when the mouse is over its name.
- Fixes renamed and removed settings: one at a time with a quick fix, or all at once with **Orca Lint: Fix All Fixable Problems**.
- Opens STL files in OrcaSlicer.

To fix presets on save:

```json
"editor.codeActionsOnSave": { "source.fixAll.orcaLint": "explicit" }
```

The extension writes configuration and preset linting details to the **Orca Lint** output channel. Use **View: Output**, then select **Orca Lint** to see the config path, loaded options, preset path, and diagnostic rules.

## Project configuration

The extension and CLI use the workspace folder's `.orcalintrc.json` for preset discovery and lint options. `include` and `exclude` are glob lists relative to that workspace folder:

```json
{
	"include": ["projects/**/stl/*.json"],
	"exclude": ["**/node_modules/**", "**/orca-schema.json"],
	"ignoreKeys": ["metadata"]
}
```

When `.orcalintrc.json` is open in VS Code, the extension provides completion and hover descriptions for `include`, `exclude`, and `ignoreKeys`, and reports errors for unknown options or values that are not lists of strings.

When the file is absent, the defaults are `**/orca-*.json` and `**/mat-*.json`, with `**/node_modules/**` and `**/orca-schema.json` excluded. `ignoreKeys` suppresses only the `unknown-setting` warning for exact key names.

## Settings

| Setting | Default | |
|---|---|---|
| `orcaLint.slicerPath` | empty | Path to the OrcaSlicer executable. When empty, it is looked up on the PATH and in the default install locations |

The kind of preset comes from the file's `type`: `process`, `filament` or `machine`.

The schema comes from the installed OrcaSlicer and is cached until the executable changes. If OrcaSlicer cannot export it, a bundled schema is used. Run **Orca Lint: Refresh Schema from OrcaSlicer** to try again. OrcaSlicer is never started from an untrusted workspace.
