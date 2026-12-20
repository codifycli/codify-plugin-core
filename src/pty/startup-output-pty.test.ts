import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SequentialPty } from './seqeuntial-pty.js';

// A real interactive bash whose .bashrc prints a greeting: commands must only return their own output
// Unix shells (zsh, bash, ls...): the Windows PowerShell pty has its own tests (windows-pty.test.ts)
describe.skipIf(process.platform === 'win32')('SequentialPty with a shell that prints on startup', () => {
  let home: string;
  const env = { HOME: process.env.HOME, SHELL: process.env.SHELL };

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'codify-startup-'));
    await fs.writeFile(path.join(home, '.bashrc'), 'echo "Welcome back, $USER!"\nfortune_line="Today is $(date +%s%N)"\necho "$fortune_line"\n');
    process.env.HOME = home;
    process.env.SHELL = '/bin/bash';
  });

  afterAll(async () => {
    process.env.HOME = env.HOME;
    process.env.SHELL = env.SHELL;
    await fs.rm(home, { force: true, recursive: true });
  });

  it('drops the greeting from the output of interactive commands, even when it changes', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const pty = new SequentialPty();
      for (let i = 0; i < 2; i++) {
        const result = await pty.spawnSafe('echo node-v22.1.0', { interactive: true });
        expect(result).toMatchObject({ status: 'success', data: 'node-v22.1.0' });
      }

      const shown = write.mock.calls.map(([chunk]) => String(chunk)).join('');
      expect(shown).not.toContain('Welcome back');
      expect(shown).not.toContain('__codify_start_');
    } finally {
      write.mockRestore();
    }
  });

  it('keeps the exit code and output of failing commands', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const result = await new SequentialPty().spawnSafe('echo oops; sh -c "exit 3"', { interactive: true });
      expect(result).toMatchObject({ status: 'error', exitCode: 3, data: 'oops' });
    } finally {
      write.mockRestore();
    }
  });
});
