import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SymlinkedLockfileError } from '../../src/errors';
import { silentLogger } from '../../src/logger';
import { prepareRun } from '../../src/refresh/prepare';
import { makeRecordingRunner } from '../helpers/recordingRunner';

let tmp = '';

afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = '';
});

describe('prepareRun pnpm capability resolution', () => {
  it('REQ-PNPM-CAP-005, REQ-PNPM-CFG-001: resolves a ranged pnpm pin before enabling delegated settings', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pap-pnpm-range-'));
    fs.writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({
        name: 'root',
        devEngines: {
          packageManager: { name: 'pnpm', version: '>=12.15.0 <13.0.0' },
        },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmp, 'pnpm-workspace.yaml'),
      'include:\n  ./config/policy.yaml: [overrides]\n',
      'utf8',
    );
    fs.mkdirSync(path.join(tmp, 'config'));
    fs.writeFileSync(path.join(tmp, 'config', 'policy.yaml'), 'overrides:\n  lodash: 4.17.21\n');
    const { runner } = makeRecordingRunner({}, { version: '12.15.4' });

    const prepared = await prepareRun({
      path: tmp,
      logger: silentLogger,
      pnpm: runner,
      dryRun: true,
      skipAudit: true,
    });

    expect(prepared.state.pnpmCapabilities.version).toBe('12.15.4');
    expect(prepared.state.configuration.isEnabled).toBe(true);
    expect(prepared.state.configuration.getOwnerSnapshot('overrides')?.path).toBe(
      path.join(tmp, 'config', 'policy.yaml'),
    );
  });
});

describe.skipIf(process.platform === 'win32')('lockfile symlink preflight', () => {
  it('REQ-WORKSPACE-011: leaves linked and dangling lockfiles intact before invoking pnpm', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pap-lockfile-link-'));
    const workspace = path.join(tmp, 'workspace');
    const sharedLock = path.join(tmp, 'shared.yaml');
    const workspaceLock = path.join(workspace, 'pnpm-lock.yaml');
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'pnpm-workspace.yaml'), 'packages: []\n');
    fs.writeFileSync(sharedLock, 'lockfileVersion: 9.0\n');
    fs.symlinkSync(sharedLock, workspaceLock);
    const { runner, calls } = makeRecordingRunner({}, { version: '12.30.1' });
    const options = { path: workspace, logger: silentLogger, pnpm: runner };

    await expect(prepareRun(options)).rejects.toBeInstanceOf(SymlinkedLockfileError);
    expect(fs.readFileSync(sharedLock, 'utf8')).toBe('lockfileVersion: 9.0\n');

    fs.unlinkSync(sharedLock);
    await expect(prepareRun({ ...options, dryRun: true })).rejects.toBeInstanceOf(
      SymlinkedLockfileError,
    );
    expect(fs.readlinkSync(workspaceLock)).toBe(sharedLock);
    expect(calls).toEqual([]);
  });
});
