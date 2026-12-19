import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { WorkspaceState } from '../../src/workspace';
import { silentLogger } from '../../src/logger';
import {
  guardWorkspaceOverrideAvailability,
  planAuditOverridesIntoCatalog,
  planWorkspaceOverrideAvailability,
  syncAuditOverridesIntoCatalog,
} from '../../src/audit/promoteWorkspaceOverrides';
import {
  planPackageJsonOverridesIntoCatalog,
  syncPackageJsonOverridesIntoCatalog,
} from '../../src/audit/promotePackageJsonOverrides';
import { makeRecordingRunner } from '../helpers/recordingRunner';

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pap-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeWorkspace(yaml: string, pkgJson?: string): WorkspaceState {
  fs.writeFileSync(path.join(tmp, 'pnpm-workspace.yaml'), yaml, 'utf8');
  if (pkgJson) fs.writeFileSync(path.join(tmp, 'package.json'), pkgJson, 'utf8');
  return WorkspaceState.initialize(tmp);
}

describe('override promotion plans', () => {
  it('REQ-OVERRIDES-012: keeps scoped and non-registry rules when promoting a plain registry override', () => {
    const specialRules = [
      "  'a@^1>@scope/*': 'catalog:'",
      "  'a>lodash': 4.17.21",
      "  'lodash:prod': 4.17.21",
      "  'composed': 'npm:lodash@4.17.21'",
    ];
    const yaml = [
      'catalog:',
      '  composed: 1.0.0',
      '  lodash: 4.17.20',
      'overrides:',
      ...specialRules,
      '  lodash: 4.17.21',
      '',
    ].join('\n');
    const plan = planAuditOverridesIntoCatalog(yaml);
    expect(plan.promotions).toEqual(new Map([['lodash', '4.17.21']]));
    expect(plan.yaml.split('overrides:\n')[1]?.trimEnd()).toBe(specialRules.join('\n'));
  });

  it('REQ-PNPM12-011: promotes grouped override rules and keeps the empty rules map', () => {
    const yaml = [
      'catalog:',
      '  unused: ignore',
      '  entries:',
      '    lodash: 4.17.20',
      'overrides:',
      '  unused: warn',
      '  rules:',
      '    lodash: 4.17.21',
      '',
    ].join('\n');
    const plan = planAuditOverridesIntoCatalog(yaml);
    expect(plan.promotions).toEqual(new Map([['lodash', '4.17.21']]));
    expect(plan.yaml).toContain('  entries:\n    lodash: 4.17.21');
    expect(plan.yaml).toContain('overrides:\n  unused: warn\n  rules: {}');
  });

  it('REQ-OVERRIDES-001: plans workspace catalog promotion without applying filesystem effects', () => {
    const yaml = "catalog:\n  vite: '6.3.5'\n\noverrides:\n  'vite@<=6.4.1': '>=6.4.2'\n";

    const plan = planAuditOverridesIntoCatalog(yaml);

    expect(plan.changed).toBe(true);
    expect(plan.promotions.get('vite')).toBe('>=6.4.2');
    expect(plan.yaml).toContain("vite: '>=6.4.2'");
    expect(yaml).toContain("vite: '6.3.5'");
  });

  it('REQ-OVERRIDES-010: plans published safe versions from explicit registry and baseline snapshots', () => {
    const yaml = "overrides:\n  'fast-xml-parser@<5.7.0': '5.11.2'\n";

    const plan = planWorkspaceOverrideAvailability({
      yaml,
      availableVersions: new Map([['fast-xml-parser', ['5.7.0', '5.11.2']]]),
      originalOverrides: new Map([
        ['fast-xml-parser@<5.7.0', { value: '^5.7.0', source: 'workspace' as const }],
      ]),
    });

    expect(plan.changed).toBe(true);
    expect(plan.yaml).toContain("'fast-xml-parser@<5.7.0': '^5.7.0'");
    expect(yaml).toContain("'fast-xml-parser@<5.7.0': '5.11.2'");
  });

  it('REQ-OVERRIDES-003: plans package.json override removal and catalog promotion without I/O', () => {
    const yaml = "catalog:\n  vite: '6.3.5'\n";
    const packageJsonText = JSON.stringify(
      { name: 'root', pnpm: { overrides: { 'vite@<=6.4.1': '>=6.4.2' } } },
      null,
      2,
    );

    const plan = planPackageJsonOverridesIntoCatalog(packageJsonText, yaml);

    expect(plan.changed).toBe(true);
    expect(plan.promotions.get('vite')).toBe('>=6.4.2');
    expect(plan.yaml).toContain("vite: '>=6.4.2'");
    expect(JSON.parse(plan.packageJsonText)).toEqual({ name: 'root' });
    expect(JSON.parse(packageJsonText)).toHaveProperty('pnpm.overrides');
  });
});

describe('guardWorkspaceOverrideAvailability', () => {
  it("REQ-OVERRIDES-010: keeps an audited-safe locked version above pnpm audit's patched minimum", async () => {
    const state = writeWorkspace('overrides:\n  pdfjs-dist@<=4.1.392: 4.2.67\n');
    const { runner } = makeRecordingRunner({
      'view pdfjs-dist versions --json': JSON.stringify(['4.2.67', '4.10.38']),
    });

    await guardWorkspaceOverrideAvailability(
      state.yaml,
      runner,
      silentLogger,
      new Map([['pdfjs-dist', '4.10.38']]),
    );

    expect(state.readWorkspaceYaml()).toContain('pdfjs-dist@<=4.1.392: 4.10.38');
  });

  it('REQ-OVERRIDES-011: preserves caret range semantics when raising an override to a safe version', async () => {
    const state = writeWorkspace("overrides:\n  transitive: '^1.0.0'\n");
    const { runner } = makeRecordingRunner({
      'view transitive versions --json': JSON.stringify(['1.0.0', '1.4.0', '1.4.1']),
    });

    await guardWorkspaceOverrideAvailability(
      state.yaml,
      runner,
      silentLogger,
      new Map([['transitive', '1.4.0']]),
    );

    expect(state.readWorkspaceYaml()).toContain("transitive: '^1.4.0'");
  });

  it('REQ-OVERRIDES-011: keeps the original caret floor when audit emits a newer exact override', async () => {
    const selector = 'fast-xml-parser@<5.7.0';
    const state = writeWorkspace(`overrides:\n  '${selector}': '5.11.2'\n`);
    const { runner } = makeRecordingRunner({
      'view fast-xml-parser versions --json': JSON.stringify(['5.7.0', '5.11.2']),
    });
    const originalOverrides = new Map([
      [selector, { value: '^5.7.0', source: 'workspace' as const }],
    ]);

    await guardWorkspaceOverrideAvailability(
      state.yaml,
      runner,
      silentLogger,
      new Map(),
      originalOverrides,
    );
    expect(state.readWorkspaceYaml()).toContain("'fast-xml-parser@<5.7.0': '^5.7.0'");
  });

  it('REQ-OVERRIDES-011: raises an original caret floor past published vulnerable versions', async () => {
    const selector = 'smol-toml@<=1.8.0';
    const state = writeWorkspace(`overrides:\n  '${selector}': '1.9.0'\n`);
    const { runner } = makeRecordingRunner({
      'view smol-toml versions --json': JSON.stringify([
        '1.7.1',
        '1.7.2',
        '1.8.0',
        '1.9.0',
        '1.9.1',
      ]),
    });
    const originalOverrides = new Map([
      [selector, { value: '^1.7.1', source: 'workspace' as const }],
    ]);

    await guardWorkspaceOverrideAvailability(
      state.yaml,
      runner,
      silentLogger,
      new Map(),
      originalOverrides,
    );

    expect(state.readWorkspaceYaml()).toContain("'smol-toml@<=1.8.0': '^1.9.0'");
  });

  it('REQ-OVERRIDES-011: raises an unsafe audit caret even without a matching original override', async () => {
    const state = writeWorkspace("overrides:\n  'smol-toml@<=1.8.0': '^1.7.1'\n");
    const { runner } = makeRecordingRunner({
      'view smol-toml versions --json': JSON.stringify([
        '1.7.1',
        '1.7.2',
        '1.8.0',
        '1.9.0',
        '1.9.1',
      ]),
    });

    await guardWorkspaceOverrideAvailability(state.yaml, runner, silentLogger);

    expect(state.readWorkspaceYaml()).toContain("'smol-toml@<=1.8.0': '^1.9.0'");
  });

  it('REQ-OVERRIDES-011: preserves comparator ranges when raising an override floor', async () => {
    const state = writeWorkspace("overrides:\n  transitive: '>=1.0.0 <2.0.0'\n");
    const { runner } = makeRecordingRunner({
      'view transitive versions --json': JSON.stringify(['1.0.0', '1.4.0', '1.4.1']),
    });

    await guardWorkspaceOverrideAvailability(
      state.yaml,
      runner,
      silentLogger,
      new Map([['transitive', '1.4.0']]),
    );

    expect(state.readWorkspaceYaml()).toContain("transitive: '>=1.4.0 <2.0.0'");
  });

  it('REQ-OVERRIDES-011: drops a raised range when its upper bound excludes every safe version', async () => {
    const selector = 'pkg@<2.0.0';
    const value = '>=1.0.0 <2.0.0';
    const state = writeWorkspace(`overrides:\n  '${selector}': '${value}'\n`);
    const { runner } = makeRecordingRunner({
      'view pkg versions --json': JSON.stringify(['1.0.0', '1.9.9', '2.0.0']),
    });
    const warnings: string[] = [];
    const logger = {
      ...silentLogger,
      warn(message: string) {
        warnings.push(message);
      },
    };

    await guardWorkspaceOverrideAvailability(
      state.yaml,
      runner,
      logger,
      new Map(),
      new Map([[selector, { value, source: 'workspace' }]]),
    );

    expect(state.readWorkspaceYaml()).not.toContain('pkg@<2.0.0');
    expect(warnings).toContain(
      `Dropping audit override pkg -> ${value}: no safe published version can be represented beyond selector ${selector}.`,
    );
  });

  it('REQ-OVERRIDES-011: preserves every alternative in an OR range', async () => {
    const state = writeWorkspace("overrides:\n  transitive: '^1.0.0 || ^2.0.0'\n");
    const { runner } = makeRecordingRunner({
      'view transitive versions --json': JSON.stringify(['1.0.0', '1.4.0', '2.0.0']),
    });

    await guardWorkspaceOverrideAvailability(
      state.yaml,
      runner,
      silentLogger,
      new Map([['transitive', '1.4.0']]),
    );

    expect(state.readWorkspaceYaml()).toContain("transitive: '^1.0.0 >=1.4.0 || ^2.0.0 >=1.4.0'");
  });

  it('REQ-OVERRIDES-009: drops catalog and transitive overrides with unpublished targets', async () => {
    const yaml =
      "catalog:\n  '@nx/azure-cache': 5.0.7\n\noverrides:\n  '@nx/azure-cache': 5.0.8\n  '@nx/azure-cache@<=5.0.7': '>=5.0.8'\n  'node-forge@<1.4.1': '^1.4.1'\n";
    const state = writeWorkspace(yaml);
    const { runner } = makeRecordingRunner({
      'view @nx/azure-cache versions --json': JSON.stringify(['5.0.7', '21.0.0-beta.0']),
      'view node-forge versions --json': JSON.stringify(['1.4.0']),
    });

    await guardWorkspaceOverrideAvailability(state.yaml, runner, silentLogger);

    const guarded = state.readWorkspaceYaml();
    expect(guarded).toContain("'@nx/azure-cache': 5.0.7");
    expect(guarded).not.toContain('overrides:');
    expect(state.desiredWorkspaceYaml).toBe(guarded);
  });

  it('REQ-OVERRIDES-009: promotes a range to its lowest published stable match', async () => {
    const yaml = "catalog:\n  vite: 6.3.5\n\noverrides:\n  'vite@<=6.4.1': '>=6.4.2'\n";
    const state = writeWorkspace(yaml);
    const { runner } = makeRecordingRunner({
      'view vite versions --json': JSON.stringify(['6.3.5', '6.4.2-beta.1', '6.4.3', '6.5.0']),
    });

    await guardWorkspaceOverrideAvailability(state.yaml, runner, silentLogger);
    const promoted = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);

    expect(promoted).toMatch(/vite:\s+["']>=6\.4\.3["']/);
    expect(promoted).not.toContain('vite@<=6.4.1');
  });
});

describe('syncAuditOverridesIntoCatalog', () => {
  it('REQ-OVERRIDES-001: promotes catalog-eligible overrides into the catalog', () => {
    const yaml =
      "packages:\n  - 'apps/*'\n\ncatalog:\n  react: '18.2.0'\n  lodash: '4.17.20'\n\noverrides:\n  react: '18.3.1'\n  lodash: '4.17.21'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("react: '18.3.1'");
    expect(out).toContain("lodash: '4.17.21'");
    expect(out).not.toContain('overrides:');
  });

  it('REQ-OVERRIDES-002: keeps transitive-only overrides (qualified key or non-catalog name)', () => {
    const yaml =
      "catalog:\n  react: '18.2.0'\n\noverrides:\n  react: '18.3.1'\n  'vite@>=7.0.0 <=7.3.1': '7.3.2'\n  unrelated: '1.0.0'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("react: '18.3.1'"); // promoted
    expect(out).toContain("'vite@>=7.0.0 <=7.3.1'"); // kept
    expect(out).toContain('unrelated'); // kept (not in catalog)
  });

  it('REQ-OVERRIDES-001: returns current content when no catalog block', () => {
    const yaml = "overrides:\n  foo: '1.0.0'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toBe(yaml);
  });

  it('REQ-WORKSPACE-008: returns empty and writes nothing when pnpm-workspace.yaml is absent', () => {
    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: 'x', packageManager: 'pnpm@10.0.0' }),
      'utf8',
    );
    const state = WorkspaceState.initialize(tmp);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toBe('');
    expect(fs.existsSync(path.join(tmp, 'pnpm-workspace.yaml'))).toBe(false);
  });
});

describe('syncPackageJsonOverridesIntoCatalog', () => {
  it('REQ-OVERRIDES-002, REQ-OVERRIDES-004: does not promote plain package.json overrides for catalog packages', () => {
    const yaml = "catalog:\n  react: '18.2.0'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        private: true,
        pnpm: {
          overrides: {
            react: '18.3.1',
            'unrelated-pkg': '1.0.0',
          },
        },
      },
      null,
      2,
    );
    const state = writeWorkspace(yaml, pkg);
    const out = syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);
    expect(out).toContain("react: '18.2.0'");
    const newPkg = fs.readFileSync(path.join(tmp, 'package.json'), 'utf8');
    expect(newPkg).toMatch(/"react"/);
    expect(newPkg).toContain('unrelated-pkg');
  });

  it('REQ-OVERRIDES-003: promotes qualified package.json overrides that match current catalog range', () => {
    const yaml = "catalog:\n  vite: '6.3.5'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: { overrides: { 'vite@<=6.4.1': '>=6.4.2' } },
      },
      null,
      2,
    );
    const state = writeWorkspace(yaml, pkg);
    const out = syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);
    expect(out).toContain("vite: '>=6.4.2'");

    const newPkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')) as {
      pnpm?: { overrides?: Record<string, string> };
    };
    expect(newPkg.pnpm?.overrides).toBeUndefined();
  });

  it('REQ-OVERRIDES-003, REQ-OVERRIDES-011: preserves caret ranges when promoting qualified package.json overrides', () => {
    const yaml = "catalog:\n  vite: '6.3.5'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: { overrides: { 'vite@<=6.4.1': '^6.4.2' } },
      },
      null,
      2,
    );
    const state = writeWorkspace(yaml, pkg);

    const out = syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);

    expect(out).toContain("vite: '^6.4.2'");
    const newPkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')) as {
      pnpm?: { overrides?: Record<string, string> };
    };
    expect(newPkg.pnpm?.overrides).toBeUndefined();
  });

  it('REQ-OVERRIDES-005, REQ-PNPM11-007: collapses redundant qualified package.json overrides with the same fix', () => {
    const yaml = "catalog:\n  react: '18.2.0'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: {
          overrides: {
            'vite@>=7.0.0 <=7.3.1': '>=7.3.2',
            'vite@>=7.1.0 <=7.3.1': '>=7.3.2',
            'rollup@>=4.0.0 <=4.58.0': '>=4.59.0',
          },
        },
      },
      null,
      2,
    );

    const state = writeWorkspace(yaml, pkg);
    const out = syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);
    expect(out).toBe(yaml); // no catalog promotions here

    const parsed = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')) as {
      pnpm?: { overrides?: Record<string, string> };
    };
    const overrides = parsed.pnpm?.overrides ?? {};
    expect(overrides['vite@>=7.0.0 <=7.3.1']).toBe('^7.3.2');
    expect(overrides['vite@>=7.1.0 <=7.3.1']).toBeUndefined();
    expect(overrides['rollup@>=4.0.0 <=4.58.0']).toBe('>=4.59.0');
  });

  it('REQ-OVERRIDES-005: collapses subset selectors and keeps the stricter fix floor', () => {
    const yaml = "catalog:\n  react: '18.2.0'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: {
          overrides: {
            'webpack@>=5.49.0 <=5.104.0': '>=5.104.1',
            'webpack@>=5.49.0 <5.104.0': '>=5.104.0',
          },
        },
      },
      null,
      2,
    );

    const state = writeWorkspace(yaml, pkg);
    const out = syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);
    expect(out).toBe(yaml); // no catalog promotions here

    const parsed = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')) as {
      pnpm?: { overrides?: Record<string, string> };
    };
    const overrides = parsed.pnpm?.overrides ?? {};
    expect(overrides['webpack@>=5.49.0 <=5.104.0']).toBe('^5.104.1');
    expect(overrides['webpack@>=5.49.0 <5.104.0']).toBeUndefined();
  });

  it('REQ-OVERRIDES-005: squashes overlapping selectors into one broader selector with the stronger fix floor', () => {
    const yaml = "catalog:\n  react: '18.2.0'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: {
          overrides: {
            'serialize-javascript@<=7.0.2': '>=7.0.3',
            'serialize-javascript@>=5.0.0 <7.0.5': '>=7.0.5',
          },
        },
      },
      null,
      2,
    );

    const state = writeWorkspace(yaml, pkg);
    const out = syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);
    expect(out).toBe(yaml);

    const parsed = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')) as {
      pnpm?: { overrides?: Record<string, string> };
    };
    const overrides = parsed.pnpm?.overrides ?? {};
    const keys = Object.keys(overrides).filter((k) => k.startsWith('serialize-javascript@'));
    expect(keys).toEqual(['serialize-javascript@<7.0.5']);
    expect(overrides['serialize-javascript@<7.0.5']).toBe('^7.0.5');
  });

  it('REQ-OVERRIDES-005, REQ-PNPM11-007: collapses open-ended (no lower bound) qualified package.json overrides', () => {
    // Mirrors the user's real-world `--ignore-workspace` run where pnpm 11
    // wrote 9 unrelated `tar` / `serialize-javascript` / `postcss`
    // selectors into pnpm.overrides. All tar entries are strict subsets
    // of `tar@<=7.5.10`, so collapse should leave one entry per package.
    const yaml = 'catalog: {}\n';
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: {
          overrides: {
            'tar@<7.5.7': '>=7.5.7',
            'tar@<=7.5.2': '>=7.5.3',
            'tar@<7.5.8': '>=7.5.8',
            'serialize-javascript@<=7.0.2': '>=7.0.3',
            'tar@<=7.5.9': '>=7.5.10',
            'tar@<=7.5.10': '>=7.5.11',
            'tar@<=7.5.3': '>=7.5.4',
            'serialize-javascript@<7.0.5': '>=7.0.5',
            'postcss@<8.5.10': '>=8.5.10',
          },
        },
      },
      null,
      2,
    );

    const state = writeWorkspace(yaml, pkg);
    syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);

    const parsed = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')) as {
      pnpm?: { overrides?: Record<string, string> };
    };
    const overrides = parsed.pnpm?.overrides ?? {};
    const keys = Object.keys(overrides);

    const tarKeys = keys.filter((k) => k.startsWith('tar@'));
    expect(tarKeys).toEqual(['tar@<=7.5.10']);
    expect(overrides['tar@<=7.5.10']).toBe('^7.5.11');

    const sjKeys = keys.filter((k) => k.startsWith('serialize-javascript@'));
    expect(sjKeys).toEqual(['serialize-javascript@<7.0.5']);
    expect(overrides['serialize-javascript@<7.0.5']).toBe('^7.0.5');

    expect(overrides['postcss@<8.5.10']).toBe('>=8.5.10');
  });

  it('REQ-OVERRIDES-003: returns desired yaml unchanged when no overrides in package.json', () => {
    const yaml = "catalog:\n  react: '18.2.0'\n";
    const state = writeWorkspace(yaml, JSON.stringify({ name: 'root' }, null, 2));
    const out = syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);
    expect(out).toBe(yaml);
  });

  it('REQ-PORTABILITY-005: preserves 4-space indentation of overrides closing brace', () => {
    // A 4-space-indented monorepo package.json has `pnpm.overrides` at nesting
    // depth 2, so the closing `}` of the overrides object should sit at 8 spaces.
    // The bug wrote only 2 spaces (hardcoded) regardless of the file's style.
    // We need a promotion to happen so the file is actually rewritten (otherwise
    // the function returns early and the original file is kept intact).
    const yaml = "catalog:\n  react: '18.2.0'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: {
          overrides: {
            // Catalog-eligible: react@<=18.2.0 satisfies the range → promoted, forcing a write.
            'react@<=18.2.0': '>=18.3.1',
            // Non-catalog: vite stays as residual override.
            'vite@<=6.4.1': '>=6.4.2',
          },
        },
      },
      null,
      4, // ← 4-space indentation
    );
    const state = writeWorkspace(yaml, pkg);
    syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);

    const newPkg = fs.readFileSync(path.join(tmp, 'package.json'), 'utf8');
    // Entry line has 12-space indent (3 levels × 4 spaces).
    expect(newPkg).toContain('\n            "vite@<=6.4.1"');
    // Closing `}` of overrides block must keep its original 8-space indent.
    expect(newPkg).toContain('\n        }');
    // Sanity: the JSON must still be valid with the correct structure.
    const parsed = JSON.parse(newPkg) as { pnpm?: { overrides?: Record<string, string> } };
    expect(parsed.pnpm?.overrides?.['vite@<=6.4.1']).toBe('>=6.4.2');
  });

  it('REQ-PORTABILITY-005: preserves tab indentation of overrides closing brace', () => {
    // Hand-crafted tab-indented package.json. The `overrides` key sits at
    // depth 2, so its closing `}` must use 2 tabs (\t\t).
    // A catalog-eligible entry forces the write path to be taken.
    const yaml = "catalog:\n  react: '18.2.0'\n";
    const pkg = [
      '{',
      '\t"name": "root",',
      '\t"pnpm": {',
      '\t\t"overrides": {',
      '\t\t\t"react@<=18.2.0": ">=18.3.1",',
      '\t\t\t"vite@<=6.4.1": ">=6.4.2"',
      '\t\t}',
      '\t}',
      '}',
      '',
    ].join('\n');
    const state = writeWorkspace(yaml, pkg);
    syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);

    const newPkg = fs.readFileSync(path.join(tmp, 'package.json'), 'utf8');
    // Closing `}` of overrides block must use 2 tabs.
    expect(newPkg).toContain('\n\t\t}');
    // Sanity: the JSON must still be valid with the correct structure.
    const parsed = JSON.parse(newPkg) as { pnpm?: { overrides?: Record<string, string> } };
    expect(parsed.pnpm?.overrides?.['vite@<=6.4.1']).toBe('>=6.4.2');
  });
});

describe('syncAuditOverridesIntoCatalog qualified overrides', () => {
  it('REQ-OVERRIDES-001: promotes catalog entry when a qualified override selector matches the catalog version', () => {
    // pnpm audit --fix writes `vite@<=6.4.1: '>=6.4.2'`; catalog is at 6.3.5.
    // Promote the range into the catalog and discard the now-dead selector.
    const yaml =
      "packages:\n  - 'apps/*'\n\ncatalog:\n  vite: '6.3.5'\n\noverrides:\n  vite@<=6.4.1: '>=6.4.2'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("vite: '>=6.4.2'");
    expect(out).not.toContain('vite@<=6.4.1');
    expect(out).not.toContain('overrides:');
  });

  it('REQ-OVERRIDES-001, REQ-OVERRIDES-011: preserves caret ranges when promoting qualified workspace overrides', () => {
    const yaml = "catalog:\n  vite: '6.3.5'\n\noverrides:\n  'vite@<=6.4.1': '^6.4.2'\n";
    const state = writeWorkspace(yaml);

    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);

    expect(out).toContain("vite: '^6.4.2'");
    expect(out).not.toContain('overrides:');
  });

  it('REQ-OVERRIDES-006: does not downgrade when a plain override already sets a higher version', () => {
    // Plain `vite: 6.4.3` should win over the qualified minimum of 6.4.2.
    const yaml =
      "catalog:\n  vite: '6.3.5'\n\noverrides:\n  vite: '6.4.3'\n  vite@<=6.4.1: '>=6.4.2'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("vite: '6.4.3'");
    expect(out).not.toContain('overrides:');
  });

  it('REQ-OVERRIDES-006: plain override below current catalog version is discarded (no downgrade)', () => {
    // Override proposes 6.2.0 but catalog already pins 6.3.5 — must not regress.
    const yaml = "catalog:\n  vite: '6.3.5'\n\noverrides:\n  vite: '6.2.0'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("vite: '6.3.5'"); // catalog version unchanged
    expect(out).not.toContain("vite: '6.2.0'");
  });

  it('REQ-OVERRIDES-006: plain override equal to current catalog version is discarded (redundant)', () => {
    // Override matches the catalog exactly — no-op, no overrides block.
    const yaml = "catalog:\n  vite: '6.3.5'\n\noverrides:\n  vite: '6.3.5'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("vite: '6.3.5'"); // catalog unchanged
    // The redundant override should be removed (not promoted, not kept)
    expect(out.indexOf("vite: '6.3.5'")).toBe(out.lastIndexOf("vite: '6.3.5'")); // only one occurrence
  });

  it('REQ-OVERRIDES-002: keeps a qualified override when the catalog version does not satisfy its selector', () => {
    // Catalog already at 6.4.2, override selector <=6.4.1 does NOT match → keep.
    const yaml = "catalog:\n  vite: '6.4.2'\n\noverrides:\n  vite@<=6.4.1: '>=6.4.2'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain('vite@<=6.4.1');
    expect(out).toContain("vite: '6.4.2'"); // catalog unchanged
  });

  it('REQ-OVERRIDES-005: collapses subset workspace overrides into the broader selector with the strongest fix', () => {
    // axios is not in the catalog, so both qualified overrides survive promotion.
    // The narrower selector should be subsumed by the broader one and the fix
    // floor lifted to the stronger of the two.
    const yaml =
      "catalog:\n  react: '18.2.0'\n\noverrides:\n  'axios@>=1.0.0 <1.15.1': '>=1.15.1'\n  'axios@>=1.0.0 <1.15.2': '>=1.15.2'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain('axios@>=1.0.0 <1.15.2');
    expect(out).toContain("'^1.15.2'");
    expect(out).not.toContain('<1.15.1');
  });

  it('REQ-OVERRIDES-005: squashes overlapping workspace selectors into one broader selector with the stronger fix floor', () => {
    const yaml = [
      'catalog: {}',
      '',
      'overrides:',
      "  'serialize-javascript@<=7.0.2': '>=7.0.3'",
      "  'serialize-javascript@>=5.0.0 <7.0.5': '>=7.0.5'",
      '',
    ].join('\n');

    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);

    const matches = out.match(/serialize-javascript@[^'"\s]+/g) ?? [];
    expect(matches).toEqual(['serialize-javascript@<7.0.5']);
    expect(out).toContain("'^7.0.5'");
  });

  it('REQ-OVERRIDES-005: collapses equivalent workspace override selectors keeping the first occurrence', () => {
    // Whitespace-only variants describe the same range; keep the first.
    const yaml =
      "catalog: {}\n\noverrides:\n  'foo@>=1.0.0 <2.0.0': '>=1.5.0'\n  'foo@>=1.0.0  <2.0.0': '>=1.7.0'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("'foo@>=1.0.0 <2.0.0': '^1.7.0'");
    expect(out).not.toContain('foo@>=1.0.0  <2.0.0');
  });

  it('REQ-OVERRIDES-005: pre-1.0 merged floors stay caret-capped within semver caret rules', () => {
    const yaml =
      "catalog: {}\n\noverrides:\n  'tiny@>=0.7.0 <0.8.0': '>=0.7.4'\n  'tiny@>=0.7.1 <0.8.0': '>=0.7.5'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("'tiny@>=0.7.0 <0.8.0': '^0.7.5'");
    expect(out).not.toContain('tiny@>=0.7.1 <0.8.0');
  });

  it('REQ-OVERRIDES-005: does not merge workspace overrides for different bare packages', () => {
    const yaml =
      "catalog: {}\n\noverrides:\n  'axios@>=1.0.0 <1.15.1': '>=1.15.1'\n  'lodash@>=4.0.0 <4.18.0': '>=4.18.0'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain('axios@>=1.0.0 <1.15.1');
    expect(out).toContain('lodash@>=4.0.0 <4.18.0');
  });

  it('REQ-OVERRIDES-005, REQ-OVERRIDES-001: collapses qualified workspace overrides while still promoting unrelated catalog entries', () => {
    const yaml =
      "catalog:\n  react: '18.2.0'\n\noverrides:\n  react: '18.3.1'\n  'axios@>=1.0.0 <1.15.1': '>=1.15.1'\n  'axios@>=1.0.0 <1.15.2': '>=1.15.2'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("react: '18.3.1'"); // promoted
    expect(out).toContain('axios@>=1.0.0 <1.15.2');
    expect(out).toContain("'^1.15.2'");
    expect(out).not.toContain('<1.15.1');
  });

  it('REQ-OVERRIDES-005, REQ-PNPM11-007: collapses open-ended (no lower bound) qualified workspace overrides', () => {
    // Reproduces the real-world case where `pnpm audit --fix` writes many
    // open-ended `<X.Y.Z` / `<=X.Y.Z` selectors for the same package. All
    // tar selectors below are strict subsets of `tar@<=7.5.10`, so the
    // collapse pass should leave a single broadest entry per package with
    // the strongest fix floor.
    const yaml = [
      'catalog: {}',
      '',
      'overrides:',
      "  'tar@<7.5.7': '>=7.5.7'",
      "  'tar@<=7.5.2': '>=7.5.3'",
      "  'tar@<7.5.8': '>=7.5.8'",
      "  'serialize-javascript@<=7.0.2': '>=7.0.3'",
      "  'tar@<=7.5.9': '>=7.5.10'",
      "  'tar@<=7.5.10': '>=7.5.11'",
      "  'tar@<=7.5.3': '>=7.5.4'",
      "  'serialize-javascript@<7.0.5': '>=7.0.5'",
      "  'postcss@<8.5.10': '>=8.5.10'",
      '',
    ].join('\n');
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);

    // Exactly one tar entry: the broadest selector with the strongest fix.
    const tarMatches = out.match(/tar@[^'"\s]+/g) ?? [];
    expect(tarMatches).toEqual(['tar@<=7.5.10']);
    expect(out).toContain("'^7.5.11'");

    // Exactly one serialize-javascript entry collapsed to broadest selector.
    const sjMatches = out.match(/serialize-javascript@[^'"\s]+/g) ?? [];
    expect(sjMatches).toEqual(['serialize-javascript@<7.0.5']);
    expect(out).toContain("'^7.0.5'");

    // postcss is alone and should remain untouched.
    expect(out).toContain('postcss@<8.5.10');
    expect(out).toContain("'>=8.5.10'");
  });

  it('REQ-OVERRIDES-005: collapses qualified workspace overrides even when no catalog block exists', () => {
    // Regression: previously the function bailed out early when the
    // workspace yaml had no `catalog:` block, so collapse never ran.
    // Mirrors the real-world `--ignore-workspace` single-package case
    // where pnpm 11 writes many open-ended selectors for the same dep.
    const yaml = [
      'overrides:',
      "  tar@<7.5.7: '>=7.5.7'",
      "  tar@<=7.5.2: '>=7.5.3'",
      "  tar@<=7.5.10: '>=7.5.11'",
      '',
    ].join('\n');
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    const tarMatches = out.match(/tar@[^'":\s]+/g) ?? [];
    expect(tarMatches).toEqual(['tar@<=7.5.10']);
    expect(out).toContain("'^7.5.11'");
  });
});

describe('cross-major warning', () => {
  it('REQ-AUDIT-003: warns when promoting an override that crosses a major boundary', () => {
    const yaml = "catalog:\n  react: '17.0.2'\n\noverrides:\n  react: '18.3.1'\n";
    const state = writeWorkspace(yaml);
    const warnings: string[] = [];
    const logger = {
      ...silentLogger,
      warn(msg: string) {
        warnings.push(msg);
      },
    };
    const out = syncAuditOverridesIntoCatalog(state.yaml, logger);
    expect(out).toContain("react: '18.3.1'");
    expect(warnings.some((w) => /Major bump promoted for react/.test(w))).toBe(true);
  });

  it('REQ-AUDIT-003: does not warn when promoted version stays within the same major', () => {
    const yaml = "catalog:\n  react: '18.2.0'\n\noverrides:\n  react: '18.3.1'\n";
    const state = writeWorkspace(yaml);
    const warnings: string[] = [];
    const logger = {
      ...silentLogger,
      warn(msg: string) {
        warnings.push(msg);
      },
    };
    syncAuditOverridesIntoCatalog(state.yaml, logger);
    expect(warnings).toEqual([]);
  });

  it('REQ-OVERRIDES-007: qualified override is discarded after promotion when catalog version no longer satisfies its selector', () => {
    // vite@<=6.4.1 is promoted: catalog range advances from 6.3.5 to >=6.4.2.
    // Its minimum no longer satisfies <=6.4.1, so the override is discarded.
    const yaml = "catalog:\n  vite: '6.3.5'\n\noverrides:\n  vite@<=6.4.1: '>=6.4.2'\n";
    const state = writeWorkspace(yaml);
    const out = syncAuditOverridesIntoCatalog(state.yaml, silentLogger);
    expect(out).toContain("vite: '>=6.4.2'");
    expect(out).not.toContain('vite@<=6.4.1');
    expect(out).not.toContain('overrides:');
  });

  it('REQ-OVERRIDES-008: after all pnpm.overrides are removed, the empty overrides and pnpm keys are also removed', () => {
    const yaml = "catalog:\n  vite: '6.3.5'\n";
    const pkg = JSON.stringify(
      {
        name: 'root',
        pnpm: { overrides: { 'vite@<=6.4.1': '>=6.4.2' } },
      },
      null,
      2,
    );
    const state = writeWorkspace(yaml, pkg);
    syncPackageJsonOverridesIntoCatalog(state, yaml, silentLogger);
    const newPkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')) as {
      pnpm?: unknown;
    };
    // Both `overrides` and the parent `pnpm` key must be gone.
    expect(newPkg.pnpm).toBeUndefined();
  });
});
