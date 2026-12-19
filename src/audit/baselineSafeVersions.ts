import semver from 'semver';
import { parseAllDocuments } from 'yaml';
import { parsePnpmAuditOutput, type PnpmAuditParseResult } from './pnpmAudit';

/**
 * Read versions that were already present and not flagged by the initial
 * audit. An audit-generated override must not replace one of these with an
 * older patched minimum and introduce a vulnerable dependency subtree.
 */
export function readBaselineSafeVersions(
  lockfileYaml: string | null,
  auditInput: string | PnpmAuditParseResult | null,
): ReadonlyMap<string, string> {
  if (!lockfileYaml) return new Map();
  let lockfile: unknown;
  try {
    lockfile = readLockfileDocument(lockfileYaml);
  } catch {
    return new Map();
  }
  if (!isRecord(lockfile) || !isRecord(lockfile['packages'])) return new Map();
  const audit = typeof auditInput === 'string' ? parsePnpmAuditOutput(auditInput) : auditInput;
  if (!audit?.complete) return new Map();

  const vulnerable = new Map<string, Set<string>>();
  for (const advisory of Object.values(audit.audit.advisories)) {
    if (!advisory.module_name || !advisory.findings) continue;
    const versions = vulnerable.get(advisory.module_name) ?? new Set<string>();
    for (const finding of advisory.findings) {
      if (finding.version) versions.add(finding.version);
    }
    vulnerable.set(advisory.module_name, versions);
  }

  const safe = new Map<string, string>();
  for (const rawKey of Object.keys(lockfile['packages'])) {
    // pnpm 6 lockfiles prefix package keys with `/`; later formats omit it.
    const key = rawKey.replace(/^\/+/, '');
    const separator = key.lastIndexOf('@');
    if (separator <= 0) continue;
    const name = key.slice(0, separator);
    const version = semver.valid(key.slice(separator + 1));
    if (!version || semver.prerelease(version) !== null) continue;
    if (vulnerable.get(name)?.has(version)) continue;
    const current = safe.get(name);
    if (!current || semver.gt(version, current)) safe.set(name, version);
  }
  return safe;
}

function readLockfileDocument(lockfileYaml: string): unknown {
  // The project document is last. Never substitute the bootstrap graph when
  // the project document lacks package data or cannot be read.
  const document = parseAllDocuments(lockfileYaml).at(-1);
  if (!document || document.errors.length > 0) return undefined;
  const lock: unknown = document.toJS();
  if (!isRecord(lock)) return undefined;
  const importers = lock['importers'];
  const root = isRecord(importers) ? importers['.'] : undefined;
  if (
    isRecord(root) &&
    ('packageManagerDependencies' in root || 'configDependencies' in root) &&
    !['dependencies', 'devDependencies', 'optionalDependencies'].some((key) => key in root)
  ) {
    return undefined;
  }
  return lock;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
