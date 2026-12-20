import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Shell, shellFromPath, Utils } from './index.js';

// Unix shells (zsh, bash, ls...): the Windows PowerShell pty has its own tests (windows-pty.test.ts)
describe.skipIf(process.platform === 'win32')('getShellRcFiles / spawn-flag agreement', () => {
  const homeDir = os.homedir();
  const originalShell = process.env.SHELL;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (originalShell === undefined) {
      delete process.env.SHELL;
    } else {
      process.env.SHELL = originalShell;
    }
    vi.restoreAllMocks();
  });

  it('prefers .bashrc for non-login bash on macOS (the CI runner case)', () => {
    process.env.SHELL = '/bin/bash';
    vi.spyOn(Utils, 'isLinux').mockReturnValue(false);
    vi.spyOn(Utils, 'isMacOS').mockReturnValue(true);

    expect(Utils.needsLoginShell()).toBe(false);
    expect(Utils.getPrimaryShellRc()).toBe(path.join(homeDir, '.bashrc'));
  });

  it('prefers .bashrc for non-login bash on Linux', () => {
    process.env.SHELL = '/bin/bash';
    vi.spyOn(Utils, 'isLinux').mockReturnValue(true);
    vi.spyOn(Utils, 'isMacOS').mockReturnValue(false);

    expect(Utils.needsLoginShell()).toBe(false);
    expect(Utils.getPrimaryShellRc()).toBe(path.join(homeDir, '.bashrc'));
  });

  it('prefers .bash_profile when a login shell is used (SHELL unset)', () => {
    delete process.env.SHELL;
    vi.spyOn(os, 'userInfo').mockReturnValue({ shell: '/bin/bash' } as ReturnType<typeof os.userInfo>);

    expect(Utils.needsLoginShell()).toBe(true);
    expect(Utils.getPrimaryShellRc()).toBe(path.join(homeDir, '.bash_profile'));
  });

  it('prefers .zshrc for zsh, which both login and non-login zsh source', () => {
    process.env.SHELL = '/bin/zsh';

    expect(Utils.getPrimaryShellRc()).toBe(path.join(homeDir, '.zshrc'));
  });
});

// Unix shells (zsh, bash, ls...): the Windows PowerShell pty has its own tests (windows-pty.test.ts)
describe.skipIf(process.platform === 'win32')('shell detection', () => {
  const homeDir = os.homedir();
  const originalShell = process.env.SHELL;

  afterEach(() => {
    if (originalShell === undefined) {
      delete process.env.SHELL;
    } else {
      process.env.SHELL = originalShell;
    }
  });

  it.each([
    ['/bin/zsh', Shell.ZSH],
    ['/bin/bash', Shell.BASH],
    ['/opt/homebrew/bin/bash', Shell.BASH],
    ['/bin/sh', Shell.SH],
    ['/bin/dash', Shell.SH],
    ['/opt/homebrew/bin/fish', Shell.FISH],
    ['/usr/bin/fish', Shell.FISH],
    ['/bin/csh', Shell.CSH],
    ['/bin/tcsh', Shell.CSH],
    ['/bin/ksh', Shell.KSH],
    ['-zsh', Shell.ZSH],
    ['/usr/local/bin/nu', undefined],
    ['', undefined],
  ])('reads %s as %s', (shellPath, expected) => {
    expect(shellFromPath(shellPath)).toBe(expected);
  });

  it('uses config.fish for fish, not .profile', () => {
    process.env.SHELL = '/opt/homebrew/bin/fish';
    expect(Utils.getShell()).toBe(Shell.FISH);
    expect(Utils.getPrimaryShellRc()).toBe(path.join(homeDir, '.config/fish/config.fish'));
  });

  it('uses .cshrc for tcsh and .profile for ksh', () => {
    process.env.SHELL = '/bin/tcsh';
    expect(Utils.getPrimaryShellRc()).toBe(path.join(homeDir, '.cshrc'));

    process.env.SHELL = '/bin/ksh';
    expect(Utils.getShellRcFiles()).toEqual([path.join(homeDir, '.profile'), path.join(homeDir, '.kshrc')]);
  });

  it('uses .profile for sh', () => {
    process.env.SHELL = '/bin/sh';
    expect(Utils.getShellRcFiles()).toEqual([path.join(homeDir, '.profile')]);
  });
});
