import semver from 'semver';
import { getBarePackageName, normalizeRange } from './semverUtil';
import { isScalar } from 'yaml';
import { getWorkspaceOverrideRules, parseWorkspaceDoc } from './workspaceYaml';
import type { PackageManifestFormat } from './workspace/packageManifest';
import { readPackageManifest } from './workspace/packageManifest';

/** Return the single registry package that this semver override can safely be compared against. */
export function getSimpleWorkspaceOverrideName(selector: string, value: string): string | null {
  const name = getBarePackageName(selector);
  if (!/^(?:@[^/@\s:*?<>]+\/)?[^/@\s:*?<>]+$/.test(name) || !normalizeRange(value)) return null;
  if (selector === name) return name;
  const range = selector.slice(name.length + 1);
  return range && semver.validRange(range) ? name : null;
}

/**
 * Read the `overrides:` block from a workspace yaml string and return a
 * `selector -> value` map.
 */
export function readWorkspaceOverrides(yaml: string): Map<string, string> {
  const out = new Map<string, string>();
  const doc = parseWorkspaceDoc(yaml);
  const rules = doc && getWorkspaceOverrideRules(doc);
  if (!rules) return out;
  for (const { key, value } of rules.items) {
    if (isScalar(key) && isScalar(value) && key.value && value.value !== null) {
      out.set(String(key.value), String(value.value));
    }
  }
  return out;
}

/** Read `pnpm.overrides` from a package.json text. Tolerant of malformed input. */
export function readPackageJsonOverrides(
  jsonText: string,
  format: PackageManifestFormat = 'json',
): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const parsed = readPackageManifest(jsonText, format) as {
      pnpm?: { overrides?: Record<string, unknown> };
    };
    const overrides = parsed?.pnpm?.overrides;
    if (overrides && typeof overrides === 'object') {
      for (const [k, v] of Object.entries(overrides)) {
        if (typeof v === 'string') out.set(k, v);
      }
    }
  } catch {
    // ignore
  }
  return out;
}

/** Combine workspace and package.json overrides into one selector-keyed map. */
export function readAllOverrides(
  workspaceYaml: string,
  rootPackageJsonText: string | null,
  format: PackageManifestFormat = 'json',
): Map<string, { value: string; source: 'workspace' | 'package.json' }> {
  const out = new Map<string, { value: string; source: 'workspace' | 'package.json' }>();
  for (const [key, value] of readWorkspaceOverrides(workspaceYaml)) {
    out.set(key, { value, source: 'workspace' });
  }
  if (rootPackageJsonText) {
    for (const [key, value] of readPackageJsonOverrides(rootPackageJsonText, format)) {
      // package.json takes precedence in display when keys collide.
      out.set(key, { value, source: 'package.json' });
    }
  }
  return out;
}
