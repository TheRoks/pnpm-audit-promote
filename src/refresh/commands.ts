import { type Logger } from '../logger';
import { PnpmCommandFailedError } from '../errors';
import type { PnpmCommandRunner } from '../pnpm';
import type { WorkspaceState } from '../workspace';

export const INSTALL_ARGS: readonly string[] = ['install', '--no-frozen-lockfile'];
export async function runAndRestore(
  pnpm: PnpmCommandRunner,
  state: WorkspaceState,
  logger: Logger,
  args: string[],
): Promise<void> {
  await runWithBuildApproval(pnpm, state, logger, args);

  state.configuration.refreshRootWorkspaceYaml(logger, `pnpm ${args[0]}`);
  const restored = state.configuration.restoreWorkspaceYaml(logger);
  if (restored) {
    await runWithBuildApproval(pnpm, state, logger, [...INSTALL_ARGS]);
    state.configuration.refreshRootWorkspaceYaml(logger, 'pnpm install');
    state.configuration.restoreWorkspaceYaml(logger);
  }
  if (args[0] === 'install' || restored) state.configuration.refreshConfigDependencies();
}

async function runWithBuildApproval(
  pnpm: PnpmCommandRunner,
  state: WorkspaceState,
  logger: Logger,
  args: string[],
): Promise<void> {
  try {
    await pnpm.run(args);
  } catch (error) {
    if (
      args[0] !== 'install' ||
      !(error instanceof PnpmCommandFailedError) ||
      !error.stderr.includes('ERR_PNPM_IGNORED_BUILDS')
    ) {
      throw error;
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY || !pnpm.runInteractive) {
      throw new PnpmCommandFailedError(
        error.args,
        error.exitCode,
        error.stderr,
        'Build scripts need a decision. Run pnpm approve-builds in the target workspace and rerun this tool, or run this tool in an interactive terminal. --force does not approve builds.',
      );
    }
    const beforeApproval = new Map(
      state.configuration
        .getSnapshots()
        .map((snapshot) => [snapshot.path, snapshot.readWorkspaceYaml()]),
    );
    logger.warn('pnpm requires a build-script decision. Opening pnpm approve-builds...');
    await pnpm.runInteractive(['approve-builds']);
    state.configuration.refreshRootWorkspaceYaml(logger, 'pnpm approve-builds');
    state.configuration.preserveApprovedBuilds(logger, beforeApproval);
    await pnpm.run(args);
  }
}
export function reconcileAfterAuditRead(state: WorkspaceState, logger: Logger): void {
  state.configuration.refreshRootWorkspaceYaml(logger, 'pnpm audit');
  state.configuration.reconcileAfterAuditRead(state.pnpmCapabilities, logger);
}
