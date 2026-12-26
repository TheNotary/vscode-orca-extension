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

The extension writes configuration and preset linting details to the **Orca Lint** output channel. Use **View: Output**, then select **Orca Lint** to see the config path, loaded `ignoreKeys`, preset path, and diagnostic rules.

## Settings

| Setting | Default | |
|---|---|---|
| `orcaLint.include` | `**/orca-*.json`, `**/mat-*.json` | Files to treat as presets |
| `orcaLint.exclude` | `**/node_modules/**`, `**/orca-schema.json` | Files that are never presets |
| `orcaLint.slicerPath` | empty | Path to the OrcaSlicer executable. When empty, it is looked up on the PATH and in the default install locations |

The extension also reads `.orcalintrc.json` from the workspace folder. Add
`ignoreKeys` to allow custom preset keys by exact name:

```json
{
	"ignoreKeys": ["metadata"]
}
```

This suppresses only the `unknown-setting` warning for those keys.

The kind of preset comes from the file's `type`: `process`, `filament` or `machine`.

The schema comes from the installed OrcaSlicer and is cached until the executable changes. If OrcaSlicer cannot export it, a bundled schema is used. Run **Orca Lint: Refresh Schema from OrcaSlicer** to try again. OrcaSlicer is never started from an untrusted workspace.
