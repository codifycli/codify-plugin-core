import { describe, expect, it } from 'vitest';

import {
  WingetExitCode,
  wingetIds,
  wingetInstallCommand,
  wingetInstallOutcome,
  wingetUninstallCommand,
  wingetUninstallOutcome,
} from './winget.js';

describe('winget', () => {
  it('builds install and uninstall commands', () => {
    expect(wingetInstallCommand('Git.Git')).toBe(
      "winget install --id 'Git.Git' --exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity"
    );
    expect(wingetInstallCommand('Microsoft.VisualStudioCode', ['--scope', 'user'])).toMatch(/--disable-interactivity --scope user$/);
    expect(wingetUninstallCommand('Git.Git')).toBe(
      "winget uninstall --id 'Git.Git' --exact --silent --accept-source-agreements --disable-interactivity"
    );
  });

  it('splits package names into ids', () => {
    expect(wingetIds('Git.Git  GitHub.cli')).toEqual(['Git.Git', 'GitHub.cli']);
    expect(wingetIds('')).toEqual([]);
  });

  it('maps install exit codes, signed or not', () => {
    expect(wingetInstallOutcome(0)).toBe('success');
    expect(wingetInstallOutcome(WingetExitCode.UPDATE_NOT_APPLICABLE)).toBe('success');
    expect(wingetInstallOutcome(-1_978_335_189)).toBe('success'); // 0x8A15002B as $LASTEXITCODE
    expect(wingetInstallOutcome(WingetExitCode.PACKAGE_ALREADY_INSTALLED)).toBe('success');
    expect(wingetInstallOutcome(WingetExitCode.INSTALL_ALREADY_INSTALLED)).toBe('success');
    expect(wingetInstallOutcome(WingetExitCode.INSTALL_REBOOT_REQUIRED_TO_FINISH)).toBe('rebootRequired');
    expect(wingetInstallOutcome(WingetExitCode.INSTALL_REBOOT_REQUIRED_FOR_INSTALL)).toBe('error');
    expect(wingetInstallOutcome(WingetExitCode.NO_APPLICATIONS_FOUND)).toBe('error');
    expect(wingetInstallOutcome(1)).toBe('error');
  });

  it('maps uninstall exit codes: a package that is not installed is gone', () => {
    expect(wingetUninstallOutcome(0)).toBe('success');
    expect(wingetUninstallOutcome(WingetExitCode.NO_APPLICATIONS_FOUND)).toBe('success');
    expect(wingetUninstallOutcome(WingetExitCode.INSTALL_REBOOT_REQUIRED_TO_FINISH)).toBe('rebootRequired');
    expect(wingetUninstallOutcome(WingetExitCode.UPDATE_NOT_APPLICABLE)).toBe('error');
  });
});
