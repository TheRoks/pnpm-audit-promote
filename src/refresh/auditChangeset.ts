import * as fs from 'node:fs';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Logger } from '../logger';
import type { PnpmCaptureRunner } from '../pnpm';
import type { WorkspaceState } from '../workspace';

/** Track only the newly generated change intent named in pnpm's output. */
export async function runAuditUpdate(
  state: WorkspaceState,
  pnpm: PnpmCaptureRunner,
  logger: Logger,
  args: string[],
): Promise<number> {
  const directory = path.join(state.paths.workspaceRoot, '.changeset');
  const existing = fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()
    ? new Set(fs.readdirSync(directory))
    : new Set<string>();
  const { stdout, stderr, exitCode } = await pnpm.capture(args, {
    includeStderr: logger.isVerbose(),
  });
  if (logger.isVerbose()) {
    if (stdout.trim()) logger.detail(stdout.trimEnd());
    if (stderr?.trim()) logger.detail(stderr.trimEnd());
  }

  const reportedPath = /^Generated a changeset at (.+) for: .+$/m.exec(
    stripVTControlCharacters(stdout),
  )?.[1];
  if (!reportedPath || !fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    return exitCode;
  }
  const name = path.basename(reportedPath);
  const generated = path.join(directory, name);
  const reported = path.resolve(state.paths.workspaceRoot, reportedPath);
  if (
    /^pnpm-update-[a-f0-9]+\.md$/.test(name) &&
    !existing.has(name) &&
    fs.lstatSync(generated, { throwIfNoEntry: false })?.isFile() &&
    fs.existsSync(reported) &&
    fs.realpathSync(generated) === fs.realpathSync(reported)
  ) {
    state.auditChangeset = { path: generated, content: fs.readFileSync(generated, 'utf8') };
  }
  return exitCode;
}
