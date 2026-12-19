# pnpm-audit-promote

[![CI](https://github.com/TheRoks/pnpm-audit-promote/actions/workflows/ci.yml/badge.svg)](https://github.com/TheRoks/pnpm-audit-promote/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/pnpm-audit-promote.svg)](https://www.npmjs.com/package/pnpm-audit-promote)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js](https://img.shields.io/node/v/pnpm-audit-promote.svg)](./package.json)

Refresh a pnpm workspace, run `pnpm audit --fix`, and **promote any
catalog-eligible overrides back into the pnpm catalog**.

Direct-dependency vulnerabilities (those resolved by a catalog package) get the
catalog bumped _before_ `pnpm audit --fix` runs, so they never end up as
overrides. Transitive-only vulnerabilities are still handled by
`pnpm audit --fix` adding overrides as usual.

Before the final install, generated overrides are checked against published
versions. If an override would replace a higher stable version already in the
original lockfile, and that version was not flagged by the initial audit, the
tool keeps the higher version when it is available in the same major release.
This avoids introducing vulnerable dependency branches by downgrading to a
patched minimum.

## Why

In a pnpm 10+ workspace using [catalogs][pnpm-catalogs], `pnpm audit --fix`
naively pins fixes via `overrides:`. For packages that are already declared in
the catalog, this is the wrong place — the fix should land in the catalog so
every workspace package picks it up consistently. This tool runs the audit
flow and then reconciles overrides back into the catalog.

[pnpm-catalogs]: https://pnpm.io/catalogs
[pnpm-config-includes]: https://pnpm.io/config-includes

## Install

```sh
# global
npm i -g pnpm-audit-promote

# or run on demand
pnpm dlx pnpm-audit-promote
npx pnpm-audit-promote
```

Requires Node.js >= 22 and `pnpm` (10, 11, or 12) available on `PATH`.
Running pnpm 12.15 through Node.js requires Node.js >= 22.13.0; pnpm's native
executables do not require Node.js after installation.

### pnpm 11 notes

`pnpm-audit-promote` runs against both pnpm 10 and pnpm 11 workspaces. When it detects pnpm 11:

- It never adds or modifies the `minimumReleaseAgeExclude` block in `pnpm-workspace.yaml`. Your release-age configuration — both the global `minimumReleaseAge` gate and any existing `minimumReleaseAgeExclude` entries — is preserved verbatim across the run. As a result, a freshly-published advisory-fix version (published less than `minimumReleaseAge` ago) may be blocked by pnpm 11's release-age gate; add it to `minimumReleaseAgeExclude` yourself if you want to allow it. When such a fix cannot satisfy your gate, the tool drops that override before the reinstall (instead of expanding your exclude list) so the install keeps working — re-run once the patch matures. Disable this with `--no-release-age-check`.

`pnpm.overrides` defined in the effective root package manifest are still migrated into the catalog, even though pnpm 11 itself no longer reads them — the migration is the whole point of running this tool. `devEngines.packageManager: pnpm@11.x` is recognized as a pnpm workspace signal alongside the legacy `packageManager` field.

### pnpm 12 notes

pnpm 12 is supported while pnpm 10 and 11 remain supported. The default audit strategy stays `pnpm audit --fix override`, so eligible fixes can be promoted into catalogs. pnpm 12's `audit.ignore` and `audit.level` settings are read when selecting direct-dependency bumps; legacy settings are honored according to the target pnpm version. If pnpm 12.7 or newer creates `pnpm-workspace.yaml` from the root `package.json` `workspaces` field during install, the tool adopts that generated file for the rest of the run. With pnpm 12 and `autoDedupe: true`, the explicit `pnpm dedupe` step is skipped because install performs deduplication.

pnpm 12.15 can [delegate workspace settings][pnpm-config-includes] through `pnpm-workspace.yaml`'s
`include` mapping. The tool reads delegated audit/release-age policy and
catalogs, writes catalog and override changes to their owning local YAML file,
and snapshots included files for recovery. Settings owned by a config
dependency are read-only; if audit fixes may need to change one, the run stops
before cleanup with guidance. Root and workspace package manifests may use
`package.json`, `package.json5`, or `package.yaml`; when more than one exists,
pnpm's precedence is `package.json`, then `package.json5`, then `package.yaml`.

For pnpm 12.24 and newer, the tool supports grouped `catalog.entries` and
`overrides.rules`. It keeps sibling policies such as `unused`, `mode`, and
`defaultSaveTarget` when refreshing dependency entries.

With pnpm 12.23 or newer, the tool passes `--no-add-release-age-exclusions`
for either audit-fix mode. Its override age check uses `referenceTime` from
workspace settings or `PNPM_CONFIG_REFERENCE_TIME` when configured.

With pnpm 12.30 or newer, config dependencies can contribute security patches
alongside workspace patches. The CLI reads their installed settings from
`node_modules/.pnpm-config` and uses pnpm's audit result after reinstalling.

For pnpm 12, `audit.ignore` takes precedence over `auditConfig.ignoreGhsas`; pnpm 12 no longer recognizes the legacy `auditConfig.ignoreCves` setting. The example workspace at [`examples/pnpm12`](./examples/pnpm12/) shows the canonical audit settings and `autoDedupe` option.

The optional `--audit-fix-mode update` selects pnpm's lockfile-update strategy. It requires pnpm 11 or newer and bypasses audit override generation, so the default `override` mode remains the recommended choice when catalog promotion is desired. The programmatic API accepts the same option as `auditFixMode: 'update'`.

With pnpm 12.30 or newer, update mode honors `update.changeset`. A generated
changeset is kept after successful refresh and rolled back with dependency
changes if a later phase fails.

#### Preparing and checking a workspace

- Use `pnpm catalog migrate` on pnpm 12.23+ to move dependency specifiers
  shared across workspace projects into the default catalog. Review the
  manifest changes and run `pnpm install` to update the lockfile. [Catalogs][pnpm-catalogs]
- Use `pnpm audit deprecations` on pnpm 12.24+ to list installed packages
  marked deprecated by their registries. [Audit diagnostics][pnpm-audit-cli]
- Use `pnpm audit engines` on pnpm 12.24+ to check installed dependencies
  against the Node.js version and platform pnpm uses. [Audit diagnostics][pnpm-audit-cli]

Run these commands separately from the advisory-driven refresh.

[pnpm-audit-cli]: https://pnpm.io/cli/audit

The target directory qualifies as a workspace root when **any** of the following are present:

- `pnpm-workspace.yaml`, or
- `pnpm-lock.yaml`, or
- the effective root package manifest (`package.json`, `package.json5`, or `package.yaml`) whose `packageManager` field starts with `pnpm@` (e.g. `"pnpm@10.0.0"` or `"pnpm@11.0.0"`), or
- the effective root package manifest whose `devEngines.packageManager` names pnpm (string form `"pnpm@11.x"` or object form `{ "name": "pnpm" }`; the format pnpm 11's `pnpm init` writes), or
- the effective root package manifest with a `pnpm` config object (e.g. a bare `pnpm.overrides`).

When `pnpm-workspace.yaml` is absent, the tool still runs the lockfile / `node_modules` cleanup, strips `pnpm.overrides` from the effective root package manifest, and runs `pnpm install` and `pnpm audit --fix`. Catalog promotion steps are skipped because pnpm catalogs only live in `pnpm-workspace.yaml` or its included settings files.

If an **enclosing** `pnpm-workspace.yaml` is found in any parent directory, the tool refuses to run by default and throws `EnclosingWorkspaceError`. This prevents `pnpm install` from silently walking up and mutating the parent monorepo's lockfile and `pnpm-workspace.yaml`. To proceed, either re-run with `--path <enclosing workspace root>` to operate on the parent, or pass `--ignore-workspace` to keep all operations local to `--path`.

## Usage

```sh
pnpm-audit-promote [options]
```

| Flag                        | Description                                                                                                                                                                                                | Default    |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `-p, --path <dir>`          | Workspace root (`pnpm-workspace.yaml`, `pnpm-lock.yaml`, or `package.json` declaring pnpm)                                                                                                                 | `cwd`      |
| `-f, --force` / `-y, --yes` | Skip the destructive-action confirmation prompt                                                                                                                                                            | `false`    |
| `-n, --dry-run`             | Plan and log changes without writing files or pnpm                                                                                                                                                         | `false`    |
| `--no-audit`                | Skip the audit + catalog promotion phase                                                                                                                                                                   |            |
| `--audit-fix-mode <mode>`   | pnpm audit strategy: `override` (default, supports catalog promotion) or `update` (pnpm 11+, updates the lockfile directly)                                                                                | `override` |
| `--no-dedupe`               | Skip `pnpm dedupe` calls                                                                                                                                                                                   |            |
| `--allow-major`             | Allow catalog bumps that cross a major version boundary (still logged as warnings). Use `--no-allow-major` to refuse them and keep the bump as an override.                                                | `true`     |
| `--no-release-age-check`    | Skip the post-audit check that drops overrides pinning a version too fresh for the workspace's `minimumReleaseAge` gate. Use for fully offline runs where registry publish times cannot be fetched.        |            |
| `--no-summary`              | Suppress the terminal-pretty run summary printed at the end                                                                                                                                                |            |
| `--summary-file <path>`     | Also write a plain-text (no ANSI) copy of the run summary to the given path. Path must be within the workspace root; outside paths are silently skipped.                                                   |            |
| `--ignore-workspace`        | Treat `--path` as the workspace root even when an enclosing `pnpm-workspace.yaml` is found in a parent directory. Forwards `--ignore-workspace` to every pnpm invocation so installs/overrides stay local. | `false`    |
| `-v, --verbose`             | Verbose output (raw pnpm output + tracing)                                                                                                                                                                 | `false`    |
| `-q, --quiet`               | Quiet output (warnings + errors only)                                                                                                                                                                      | `false`    |
| `-V, --version`             | Print version                                                                                                                                                                                              |            |
| `-h, --help`                | Print help                                                                                                                                                                                                 |            |

### Example

```sh
pnpm-audit-promote --force
pnpm-audit-promote --dry-run --verbose

# operate on a single package nested inside another pnpm monorepo
pnpm-audit-promote --path ./examples/angular-v20 --ignore-workspace --force
```

A minimal end-to-end fixture lives under [`examples/basic`](./examples/basic/) — see its [README](./examples/basic/README.md) for a `--dry-run` walkthrough. pnpm 12 settings are shown in [`examples/pnpm12`](./examples/pnpm12/).

### Output modes

- **Default (`normal`)**: clean, decision-focused CLI output (phases, actions, and outcomes).
- **`--verbose`**: includes everything from default mode plus raw `pnpm` command output.
- **`--quiet`**: warnings + errors only.

## What it does (in order)

1. Ask for confirmation, then snapshot the lockfile, workspace YAML, and in-scope package manifests.
2. Capture the initial advisory state before removing existing overrides.
3. Remove the lockfile and `node_modules`, then strip single-package semver workspace rules and package-manifest overrides. Keep workspace rules that use scoped selectors or non-semver values.
4. Run `pnpm install` and optional `pnpm dedupe`.
5. When audit is enabled, plan direct-dependency fixes from the post-cleanup audit. Apply safe catalog and package-manifest bumps, then reinstall if they changed.
6. Run `pnpm audit --fix`, validate generated overrides against published versions and release-age settings, and promote catalog-eligible fixes.
7. Reinstall and optionally dedupe the post-audit dependency graph.
8. Capture the final audit state and return or render the run summary.

Refresh requires a regular `pnpm-lock.yaml` when a lockfile exists. It checks
for symlinked lockfiles before cleanup, including when pnpm itself can update
the symlink target.

After pnpm commands the tool re-applies the _desired_ `pnpm-workspace.yaml`
when pnpm rewrites it, preserving user settings and catalog changes. If pnpm
12.7+ creates the file from `package.json` `workspaces`, that new file becomes
the desired workspace configuration.

If a phase fails after the initial snapshot, the tool restores the original
lockfile, workspace YAML, and in-scope `package.json` files before returning
the error. It keeps build-script decisions recorded through `pnpm
approve-builds`, including optional Node peer entries pnpm 12.30 can add for
native dependencies in mixed-Node workspaces. Run `pnpm install` to rebuild
`node_modules` before resuming work.

### Concrete example

Before:

```yaml
# pnpm-workspace.yaml
catalog:
  react: '18.2.0'
  lodash: '4.17.20'
```

`pnpm audit --fix` would normally produce:

```yaml
catalog:
  react: '18.2.0'
  lodash: '4.17.20'
overrides:
  react: '18.3.1' # direct dep — should live in the catalog
  'foo@<1.0.0': '1.0.1' # transitive — keep as override
```

After `pnpm-audit-promote`:

```yaml
catalog:
  react: '18.3.1'
  lodash: '4.17.20'
overrides:
  'foo@<1.0.0': '1.0.1'
```

## Programmatic API

```ts
import { refreshDeps, createLogger } from 'pnpm-audit-promote';

const result = await refreshDeps({
  path: '/path/to/workspace',
  force: true,
  dryRun: false,
  logger: createLogger({ level: 'verbose' }),
  // Optional — all default-friendly:
  // skipAudit: false,
  // skipDedupe: false,
  // auditFixMode: 'override', // or 'update' on pnpm 11+
  // allowMajor: true,
  // ignoreWorkspace: false, // forward --ignore-workspace to pnpm
  // summary: true,          // render terminal summary at the end
  // summaryFile: './summary.txt',  // must resolve within the workspace root
  // confirm: async ({ force, dryRun }) => true, // override the destructive-action prompt
  // pnpm: customPnpmRunner, // inject a fake/recording PnpmRunner in tests
});

if (result.auditStatus === 'complete') {
  console.log(`Fixed ${result.fixedAdvisories.length} vulnerabilities in ${result.durationMs}ms.`);
} else {
  console.warn(`Final vulnerability status: ${result.auditStatus ?? 'unknown'}.`);
}
```

`refreshDeps` resolves to a [`RefreshResult`](./src/refresh.ts) with:

- `canceled` — `true` when the destructive-action prompt was declined.
- `durationMs` — wall-clock duration of the run.
- `auditStatus` — final verification state: `complete`, `failed`, or `skipped`.
- `catalogChanges`, `overrideChanges` — direct-dep catalog bumps and the overrides that were added/modified.
- `initialAdvisories`, `finalAdvisories`, `fixedAdvisories` — the audit-derived vulnerability sets before, after, and the diff.
- `summary` — the full structured `RunSummaryData` regardless of the `summary` rendering flag (so CI can serialize it).

### Public API

All names exported from the package root are public compatibility surfaces and
follow the package's semantic-versioning policy.

The primary integration is `refreshDeps`, with `RefreshOptions`,
`RefreshResult`, and `AuditFixMode`. Its supported collaborators include
`Logger`, `LogLevel`, `ConsoleLoggerOptions`, `createLogger`, `consoleLogger`,
`silentLogger`, `ConfirmFn`, and `ConfirmContext`. Result consumers can use
`AdvisorySummary`, `AuditStatus`, `CatalogChange`, `OverrideChange`,
`RunSummaryData`, and `Severity`. Typed errors are
`WorkspaceNotFoundError`, `EnclosingWorkspaceError`, `PnpmNotInstalledError`,
`PnpmCommandFailedError`, and `NonInteractiveConfirmationError`.

Lower-level integration exports are `WorkspaceState`, `createPnpmRunner`,
`ensurePnpmAvailable`, `PnpmRunner`, `PnpmOptions`, `renderTerminalSummary`,
and `RenderOptions`. They remain public for compatibility; new integrations
should prefer `refreshDeps` unless they need direct access to these lower-level
operations. `PKG_VERSION` is package metadata.

The `pnpm` option on `RefreshOptions` accepts a custom `PnpmRunner`, which is
useful for tests and advanced integrations. The `confirm` option replaces the
stdin-based prompt for CI or applications with their own confirmation UI.

## Limitations

- YAML catalog edits use the YAML AST and preserve surrounding formatting;
  JSON edits use `jsonc-parser` for minimal, structure-aware changes.
  Unusual constructs (YAML anchors, custom comments inside the catalog block)
  are not deeply parsed.
- Only the root `package.json`'s `pnpm.overrides` is promoted into the catalog.
- `pnpm` must be available on `PATH`. The tool does not bundle pnpm.
- Direct-dependency promotion uses `pnpm audit --json`; if pnpm changes that
  schema, the pre-audit bump becomes a no-op (the safety net via post-audit
  promotion still works).

## Troubleshooting

- **`ERR_PNPM_IGNORED_BUILDS` during install** — a newly resolved dependency
  needs a build-script decision. In an interactive terminal, the tool opens
  `pnpm approve-builds` and then retries the install. Select only scripts you
  trust; pnpm records both allowed and denied packages in the target
  workspace's build settings. In CI or another noninteractive environment,
  run `pnpm approve-builds` in the target workspace beforehand and commit the
  resulting decision. `--force` skips only the cleanup confirmation; it does
  not approve dependency scripts.
- **`pnpm is not installed or not on PATH`** — install pnpm globally
  (`npm i -g pnpm`) or use Corepack.
- **pnpm 12 rejects a workspace setting** — pnpm 12 rejects unrecognized
  workspace settings. Remove or migrate settings that the installed pnpm
  version does not support before running this tool.
- **Refusing to run destructive operations non-interactively** — re-run with
  `--force` (or `--yes`) when running from CI.
- **A `node_modules` folder cannot be fully removed (Windows)** — close any
  process holding files open (editors, dev servers) and re-run.
- **`Refusing to operate on '<path>': an enclosing pnpm workspace was found at '<parent>'`**
  — the directory you targeted sits inside another pnpm workspace. `pnpm install` would walk up and mutate that parent's `pnpm-workspace.yaml` and `pnpm-lock.yaml`. Either re-run with `--path <parent>` to refresh the whole monorepo, or pass `--ignore-workspace` to keep every pnpm invocation local to your `--path`.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE)
