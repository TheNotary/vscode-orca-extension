# Orca Slicer Extension

Note: This is an experiment designed to support my needs to review my slicer setting (Orca) as code.  If you think this is handy and worth someone's deliberate attention, please feel free to drop an issue here or search one on Orca.

If you work through Orca via the terminal and VS Code, you may find this extension interesting.


### Features

- [x] CLI linter and autofixer for settings profiles
- [x] Mouse-over attribute names in your profile's JSON to see description 
- [x] Show invalid entries in the profile's JSON via Squigglie line, mouse over for linting error
- [x] Show depricated attributes with migration notes
- [x] Double-click an STL to open via `orca-slicer`
- [x] Autocomplete

### Packages

- [orca-lint](orca-lint/README.md): the CLI and library, published to npm
- [extension](extension/README.md): the VS Code extension, which bundles `orca-lint`

### Development

This needs Node 24.5 or later. The published CLI runs on Node 22.14 or later.

```
npm install
npm run build
npm run typecheck
npm test                    # Everything, including tests inside a downloaded VS Code
npm test -w orca-lint       # Only the CLI and library
npm run package -w extension
```

On Linux without a display, run the extension tests with `xvfb-run -a npm test`. They use a fake OrcaSlicer, so none has to be installed.

`orca-schema.json` is the schema that both packages ship as a fallback. To update it, replace it with the output of `orca-slicer --export-preset-schema orca-schema.json`.

### Releasing

Set the same version in `orca-lint/package.json` and `extension/package.json`, run `npm install`, commit, and push a matching tag such as `v0.1.0`. The release workflow tests both packages, publishes the extension to the VS Code Marketplace and Open VSX, and stages `orca-lint` on npm. The npm version goes live once you approve it with 2FA, in the Staged Packages tab on npmjs.com.

The workflow needs this setup:

- npm: this repository and `release.yml` as a trusted publisher in the package's settings, without allowing `npm publish`.
- VS Code Marketplace: the publisher `thenotary`, with a Trusted Publishing policy for `release.yml`.
- Open VSX: the namespace `thenotary`, and an access token stored as the repository secret `OVSX_PAT`.

If one registry fails, fix its setup and re-run only that job.


## Install From Source

```ps1
npm run build
npm run package -w extension

code-oss --install-extension ".\extension\orca-lint-vscode-0.1.1.vsix" --force
```