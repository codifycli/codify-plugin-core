import { describe, expect, it } from 'vitest';

import {
  addToPathList,
  base64Output,
  buildPowerShellScript,
  decodeBase64Lines,
  decodeClixml,
  getPowerShellProfiles,
  isSamePathEntry,
  powerShellArgs,
  psQuote,
  RELOAD_ENVIRONMENT,
  removeFromPathList,
  runPowerShell,
  splitPathList,
  toUnsignedExitCode,
} from './windows.js';

const onWindows = process.platform === 'win32';

describe('Windows helpers (run everywhere)', () => {
  it('quotes PowerShell literals', () => {
    expect(psQuote('Git.Git')).toBe("'Git.Git'");
    expect(psQuote("it's")).toBe("'it''s'");
    expect(psQuote('$env:Path; `whoami`')).toBe("'$env:Path; `whoami`'");
    expect(psQuote('a\u2019b')).toBe("'a\u2019\u2019b'");
  });

  it('builds the script: the command, then its exit code', () => {
    const script = buildPowerShellScript('winget list');
    const lines = script.split('\n');

    expect(script).toContain("$ProgressPreference = 'SilentlyContinue'");
    expect(script).not.toContain('GetEnvironmentVariables');
    expect(lines.indexOf('winget list')).toBeGreaterThan(lines.indexOf('$global:LASTEXITCODE = 0'));
    expect(lines.slice(-3)).toEqual(['if ($?) { exit 0 }', 'if ($LASTEXITCODE) { exit $LASTEXITCODE }', 'exit 1']);
  });

  it('reloads the environment from the registry before the command when asked', () => {
    const script = buildPowerShellScript('git --version', { reloadEnvironment: true });

    expect(script).toContain(RELOAD_ENVIRONMENT);
    expect(script.indexOf(RELOAD_ENVIRONMENT)).toBeLessThan(script.indexOf('git --version'));
    // Machine first, then the user's (which win), Path merged rather than replaced
    expect(RELOAD_ENVIRONMENT).toContain("@('Machine', 'User')");
    expect(RELOAD_ENVIRONMENT).toContain("[Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path");
    expect(RELOAD_ENVIRONMENT).toContain("'USERNAME'");
  });

  it('passes the script encoded, without a profile', () => {
    const args = powerShellArgs('Write-Output "héllo"');

    expect(args.slice(0, -1)).toEqual([
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-OutputFormat', 'Text', '-EncodedCommand',
    ]);
    expect(Buffer.from(args.at(-1)!, 'base64').toString('utf16le')).toBe('Write-Output "héllo"');
  });

  it('decodes CLIXML error output', () => {
    const clixml = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="Error">Get-Item : Cannot find path_x000D__x000A_</S><S S="Error">&lt;C:\\nope&gt; &amp; more_x000D__x000A_</S></Objs>';

    expect(decodeClixml(clixml)).toBe('Get-Item : Cannot find path\r\n<C:\\nope> & more\r\n');
    expect(decodeClixml('plain output')).toBe('plain output');
    expect(decodeClixml('before\n#< CLIXML\n<Objs><S S="Error">x</S></Objs>')).toBe('before\nx');
  });

  it('compares exit codes unsigned', () => {
    // winget's "no applicable upgrade", as PowerShell's $LASTEXITCODE and as Node reports it
    expect(toUnsignedExitCode(-1_978_335_189)).toBe(0x8A_15_00_2B);
    expect(toUnsignedExitCode(2_316_632_107)).toBe(0x8A_15_00_2B);
    expect(toUnsignedExitCode(1)).toBe(1);
  });

  it('decodes base64 output lines', () => {
    const encoded = Buffer.from('C:\\Users\\José\\Documents\\WindowsPowerShell\\profile.ps1', 'utf8').toString('base64');
    expect(decodeBase64Lines(`${encoded}\r\n\r\n`)).toEqual(['C:\\Users\\José\\Documents\\WindowsPowerShell\\profile.ps1']);
    expect(decodeBase64Lines('Some warning text\r\n')).toEqual([]);
    expect(base64Output('$PROFILE')).toContain('[Convert]::ToBase64String');
  });

  describe('Path lists', () => {
    const userPath = '%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Tools\\bin\\;;';

    it('splits and compares entries', () => {
      expect(splitPathList(userPath)).toEqual(['%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps', 'C:\\Tools\\bin\\']);
      expect(splitPathList(undefined)).toEqual([]);
      expect(isSamePathEntry('C:\\Tools\\bin\\', 'c:\\tools\\BIN')).toBe(true);
      expect(isSamePathEntry('C:\\Tools\\bin', 'C:\\Tools\\bin2')).toBe(false);
    });

    it('adds a folder once, first or last, keeping references', () => {
      expect(addToPathList(userPath, 'C:\\Go\\bin', false))
        .toBe('C:\\Go\\bin;%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Tools\\bin\\');
      expect(addToPathList(userPath, 'C:\\Go\\bin', true))
        .toBe('%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Tools\\bin\\;C:\\Go\\bin');
      expect(addToPathList(userPath, 'c:\\tools\\bin', true)).toBeNull();
      expect(addToPathList('', 'C:\\Go\\bin', true)).toBe('C:\\Go\\bin');
    });

    it('removes a folder', () => {
      expect(removeFromPathList(userPath, 'C:\\TOOLS\\bin')).toBe('%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps');
      expect(removeFromPathList(userPath, 'C:\\Other')).toBeNull();
    });
  });
});

describe.runIf(onWindows)('Windows PowerShell (Windows only)', () => {
  it('passes native exit codes on', async () => {
    expect((await runPowerShell('cmd.exe /c exit 3')).exitCode).toBe(3);
    expect((await runPowerShell('Write-Output ok')).exitCode).toBe(0);
    expect((await runPowerShell('Get-Item -LiteralPath C:\\does\\not\\exist')).exitCode).toBe(1);
    expect((await runPowerShell("throw 'boom'")).exitCode).toBe(1);
  }, 30_000);

  it('keeps quotes and non ASCII characters', async () => {
    const result = await runPowerShell(base64Output('\'say "héllo"\''));
    expect(decodeBase64Lines(result.stdout)).toEqual(['say "héllo"']);
  }, 30_000);

  it('reloads user variables and Path from the registry', async () => {
    const name = `CODIFY_TEST_${process.pid}`;
    const folder = `C:\\codify-test-${process.pid}`;
    await runPowerShell(`[Environment]::SetEnvironmentVariable('${name}', 'from-registry', 'User')`);

    try {
      const stale = await runPowerShell(`$env:${name}`);
      expect(stale.stdout.trim()).toBe('');

      const fresh = await runPowerShell(`$env:${name}`, { reloadEnvironment: true });
      expect(fresh.stdout.trim()).toBe('from-registry');

      const before = (await runPowerShell('$env:Path')).stdout.trim();
      const merged = (await runPowerShell('$env:Path', { reloadEnvironment: true })).stdout.trim();
      // Entries of this process are kept, and nothing is repeated
      for (const entry of splitPathList(before)) {
        expect(splitPathList(merged).some((e) => isSamePathEntry(e, entry))).toBe(true);
      }

      const lower = splitPathList(merged).map((e) => e.replace(/\\+$/, '').toLowerCase());
      expect(new Set(lower).size).toBe(lower.length);
      expect(merged).not.toContain(folder);
    } finally {
      await runPowerShell(`[Environment]::SetEnvironmentVariable('${name}', $null, 'User')`);
    }
  }, 60_000);

  it('finds the PowerShell profiles from PowerShell', async () => {
    const profiles = await getPowerShellProfiles();
    expect(profiles[0]).toMatch(/WindowsPowerShell\\profile\.ps1$/i);
  }, 30_000);
});
