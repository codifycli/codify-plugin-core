import { describe, expect, it } from 'vitest';

import { BackgroundPty } from './background-pty.js';
import { SequentialPty } from './seqeuntial-pty.js';

// The Windows PowerShell ptys. The Unix ones are tested in sequential-pty.test.ts and background-pty.test.ts
describe.runIf(process.platform === 'win32')('Windows ptys', () => {
  it('SequentialPty runs a command in Windows PowerShell 5.1', async () => {
    const pty = new SequentialPty();
    const result = await pty.spawnSafe('$PSVersionTable.PSVersion.Major');

    expect(result).toMatchObject({ exitCode: 0, status: 'success' });
    expect(result.data).toContain('5');
  }, 30_000);

  it('SequentialPty reports exit codes and keeps quotes', async () => {
    const pty = new SequentialPty();

    expect(await pty.spawnSafe('cmd.exe /c exit 7')).toMatchObject({ exitCode: 7, status: 'error' });
    expect(await pty.spawnSafe('Get-Item -LiteralPath C:\\does\\not\\exist')).toMatchObject({ exitCode: 1, status: 'error' });
    expect((await pty.spawnSafe('Write-Output "a \'b\' c"')).data).toContain("a 'b' c");
  }, 30_000);

  it('SequentialPty runs in the cwd', async () => {
    const pty = new SequentialPty();
    const result = await pty.spawnSafe('(Get-Location).Path', { cwd: 'C:\\Windows' });
    expect(result.data).toContain('C:\\Windows');
  }, 30_000);

  it('BackgroundPty runs commands in parallel', async () => {
    const pty = new BackgroundPty();

    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => pty.spawnSafe(`Write-Output ${i}`)));
    expect(results.map((r) => r.data.trim())).toEqual(Array.from({ length: 10 }, (_, i) => String(i)));
    expect(results.every((r) => r.status === 'success')).toBe(true);

    expect(await pty.spawnSafe('cmd.exe /c exit 4')).toMatchObject({ exitCode: 4, status: 'error' });
    expect(await pty.kill()).toMatchObject({ exitCode: 0 });
  }, 60_000);
});
