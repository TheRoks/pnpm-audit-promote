import { describe, expect, it } from 'vitest';
import { readBaselineSafeVersions } from '../../src/audit/baselineSafeVersions';

describe('readBaselineSafeVersions', () => {
  it('REQ-OVERRIDES-010: keeps the highest audited-safe locked version per package', () => {
    const lock =
      'packages:\n  pdfjs-dist@4.2.67: {}\n  pdfjs-dist@4.10.38: {}\n  braces@3.0.3: {}\n';
    const audit = JSON.stringify({
      advisories: {
        '1': {
          module_name: 'braces',
          findings: [{ version: '3.0.3' }],
        },
      },
    });

    const safe = readBaselineSafeVersions(lock, audit);

    expect(safe.get('pdfjs-dist')).toBe('4.10.38');
    expect(safe.has('braces')).toBe(false);
  });

  it('REQ-OVERRIDES-010: does not trust locked versions when the initial audit is unavailable', () => {
    expect(readBaselineSafeVersions('packages:\n  pdfjs-dist@4.10.38: {}\n', '')).toEqual(
      new Map(),
    );
  });

  it('REQ-OVERRIDES-010: reads the workspace lock document in pnpm 12 multi-document locks', () => {
    const lock = [
      '---',
      'lockfileVersion: "9.0"',
      'importers:',
      '  .:',
      '    packageManagerDependencies:',
      '      pnpm:',
      '        specifier: 12.9.1',
      '        version: 12.9.1',
      'packages:',
      '  pnpm@12.9.1: {}',
      '---',
      'lockfileVersion: "9.0"',
      'settings:',
      '  autoInstallPeers: true',
      'importers:',
      '  .: {}',
      'packages:',
      '  pdfjs-dist@4.10.38: {}',
      '',
    ].join('\n');

    const safe = readBaselineSafeVersions(lock, JSON.stringify({ advisories: {} }));

    expect(safe.get('pdfjs-dist')).toBe('4.10.38');
    expect(safe.has('pnpm')).toBe(false);
  });

  it('REQ-PNPM12-016: reads v13 project packages and excludes bootstrap, runtime and registry-qualified keys', () => {
    const boot = [
      'lockfileVersion: "9.0"',
      'importers:',
      '  .:',
      '    packageManagerDependencies: {}',
      'packages:',
      '  pnpm@12.30.1: {}',
    ].join('\n');
    const project = [
      '{',
      '  "lockfileVersion": "13.0",',
      '  "projects": {".": {"dependencies": {"picocolors": "catalog:"}}},',
      '  "packages": {',
      '    "picocolors@1.1.1": {},',
      '    "picocolors@internal:2.0.0": {},',
      '    "node@tool:24.6.0": {},',
      '  },',
      '}',
    ].join('\n');
    const audit = '{"advisories":{}}';

    expect(readBaselineSafeVersions(`${boot}\n---\n${project}`, audit)).toEqual(
      new Map([['picocolors', '1.1.1']]),
    );
    expect(readBaselineSafeVersions(`${boot}\n---\n{"lockfileVersion":"13.0"}`, audit)).toEqual(
      new Map(),
    );
    expect(readBaselineSafeVersions(boot, audit)).toEqual(new Map());
  });

  it('REQ-OVERRIDES-010: accepts package keys from pnpm 6 lockfiles', () => {
    const safe = readBaselineSafeVersions(
      'packages:\n  /pdfjs-dist@4.10.38: {}\n',
      JSON.stringify({ advisories: {} }),
    );

    expect(safe.get('pdfjs-dist')).toBe('4.10.38');
  });
});
