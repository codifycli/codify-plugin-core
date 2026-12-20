import { psQuote, toUnsignedExitCode } from './windows.js';

/**
 * winget's exit codes (HRESULTs, `APPINSTALLER_CLI_ERROR_*` in winget-cli's doc/windows/package-manager/winget/
 * returnCodes.md). PowerShell shows them signed (`$LASTEXITCODE` -1978335189 is 0x8A15002B), Node unsigned: compare
 * with toUnsignedExitCode.
 */
export const WingetExitCode = {
  /** 0x8A150014: no package matches the id (install: unknown id; uninstall: nothing installed with that id) */
  NO_APPLICATIONS_FOUND: 0x8A_15_00_14,
  /**
   * 0x8A15002B: `winget install` of a package that is installed tries an upgrade, and there is none ("No available
   * upgrade found"). The package is installed: success.
   */
  UPDATE_NOT_APPLICABLE: 0x8A_15_00_2B,
  /** 0x8A150061: the package is already installed (`--no-upgrade`). Success */
  PACKAGE_ALREADY_INSTALLED: 0x8A_15_00_61,
  /** 0x8A150109: installed, a restart is needed to finish. Success, then a reboot request */
  INSTALL_REBOOT_REQUIRED_TO_FINISH: 0x8A_15_01_09,
  /** 0x8A15010A: the installer needs a restart before it can install. Nothing was installed */
  INSTALL_REBOOT_REQUIRED_FOR_INSTALL: 0x8A_15_01_0A,
  /** 0x8A15010D: the installer says another version is already installed. Success */
  INSTALL_ALREADY_INSTALLED: 0x8A_15_01_0D,
} as const;

export type WingetOutcome = 'error' | 'rebootRequired' | 'success';

/** What a `winget install` exit code means for installViaPkgMgr. */
export function wingetInstallOutcome(exitCode: number): WingetOutcome {
  switch (toUnsignedExitCode(exitCode)) {
    case 0:
    case WingetExitCode.UPDATE_NOT_APPLICABLE:
    case WingetExitCode.PACKAGE_ALREADY_INSTALLED:
    case WingetExitCode.INSTALL_ALREADY_INSTALLED: {
      return 'success';
    }

    case WingetExitCode.INSTALL_REBOOT_REQUIRED_TO_FINISH: {
      return 'rebootRequired';
    }

    default: {
      return 'error';
    }
  }
}

/** What a `winget uninstall` exit code means for uninstallViaPkgMgr: a package that isn't installed is removed. */
export function wingetUninstallOutcome(exitCode: number): WingetOutcome {
  switch (toUnsignedExitCode(exitCode)) {
    case 0:
    case WingetExitCode.NO_APPLICATIONS_FOUND: {
      return 'success';
    }

    case WingetExitCode.INSTALL_REBOOT_REQUIRED_TO_FINISH: {
      return 'rebootRequired';
    }

    default: {
      return 'error';
    }
  }
}

/**
 * `winget install` of one package by its exact id (ex: `Git.Git`), without prompts. Flags come from the per-manager
 * options (ex: `['--scope', 'user']`, `['--version', '2.45.0']`) and are passed as written.
 */
export function wingetInstallCommand(id: string, flags: string[] = []): string {
  return [
    'winget install --id', psQuote(id),
    '--exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity',
    ...flags,
  ].join(' ');
}

/** `winget uninstall` of one package by its exact id. uninstall has no package agreements to accept. */
export function wingetUninstallCommand(id: string, flags: string[] = []): string {
  return [
    'winget uninstall --id', psQuote(id),
    '--exact --silent --accept-source-agreements --disable-interactivity',
    ...flags,
  ].join(' ');
}

/** Package names for winget are ids separated by spaces (like the other managers): one command each. */
export function wingetIds(packageName: string): string[] {
  return packageName.split(/\s+/).filter(Boolean);
}
