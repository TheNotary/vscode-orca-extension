# Orca Slicer Extension

Note: This is an experiment designed to support my needs to review my slicer setting (Orca) as code.  If you think this is handy and worth someone's deliberate attention, please feel free to drop an issue here or search one on Orca.

If you work through Orca via the terminal and VS Code, you may find this extension interesting.


### Features

- [x] CLI linter and autofixer for settings profiles
- [x] Mouse-over attribute names in your profile's JSON to see description 
- [x] Show invalid entries in the profile's JSON via Squigglie line, mouse over for linting error
- [x] Show depricated attributes with migration notes
- [x] Double-click an STL to open via `orca-slicer`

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

Set the same version in `orca-lint/package.json` and `extension/package.json`, run `npm install`, commit, and push a matching tag such as `v0.1.0`. The release workflow tests both packages and publishes them to npm, the VS Code Marketplace and Open VSX.

Before the first release:

1. Add a license.
2. npm: publish `orca-lint` once by hand, then add this repository and `release.yml` as its trusted publisher. Use a later version for the first tag, because npm does not accept the same version twice.
3. VS Code Marketplace: create the publisher `thenotary`, or change `publisher` in `extension/package.json`, and add a Trusted Publishing policy for `release.yml`.
4. Open VSX: create the same namespace and store an access token as the repository secret `OVSX_PAT`.

