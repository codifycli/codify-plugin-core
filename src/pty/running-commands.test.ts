import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COMMAND_FINISHED_MESSAGE_CMD,
  COMMAND_STARTED_MESSAGE_CMD,
  RunningCommands,
} from './running-commands.js';
import { SequentialPty } from './seqeuntial-pty.js';

describe('RunningCommands', () => {
  const originalSend = process.send;
  const originalConnected = Object.getOwnPropertyDescriptor(process, 'connected');
  let sent: Array<{ cmd: string; data: any; requestId: string }>;

  beforeEach(() => {
    sent = [];
    process.send = ((message: any) => {
      sent.push(message);
      return true;
    }) as typeof process.send;
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
  });

  afterEach(() => {
    process.send = originalSend;
    if (originalConnected) {
      Object.defineProperty(process, 'connected', originalConnected);
    } else {
      delete (process as any).connected;
    }
  });

  it('Tells the CLI when a command starts and finishes', () => {
    const id = RunningCommands.started('brew install git', { cwd: '/tmp' }, { stop() {}, write() {} });
    RunningCommands.finished(id, 1);
    // Only once
    RunningCommands.finished(id, 1);

    expect(sent).toEqual([
      {
        cmd: COMMAND_STARTED_MESSAGE_CMD,
        data: { acceptsInput: true, canStop: true, command: 'brew install git', cwd: '/tmp', id },
        requestId: '',
      },
      { cmd: COMMAND_FINISHED_MESSAGE_CMD, data: { exitCode: 1, id }, requestId: '' },
    ]);
  });

  it('Says when a command has no stdin or cannot be stopped', () => {
    const id = RunningCommands.started('ls');
    expect(sent[0].data).toMatchObject({ acceptsInput: false, canStop: false, id });
    RunningCommands.finished(id, 0);
  });

  it('Routes input and stop requests to the running command only', () => {
    const write = vi.fn();
    const stop = vi.fn();
    const id = RunningCommands.started('read x', {}, { stop, write });

    RunningCommands.write(id, 'y\r');
    RunningCommands.stop(id);
    RunningCommands.write('unknown', 'n\r');
    RunningCommands.finished(id, 0);
    RunningCommands.write(id, 'late\r');
    RunningCommands.stop(id);

    expect(write).toHaveBeenCalledExactlyOnceWith('y\r');
    expect(stop).toHaveBeenCalledOnce();
  });

  // A Unix shell's `read`
  it.skipIf(process.platform === 'win32')('Lets the user answer a prompt of a SequentialPty command', async () => {
    const pty = new SequentialPty();
    const result = pty.spawnSafe('printf "Continue? "; read answer; echo "answer=$answer"');

    await vi.waitFor(() => expect(sent.some((m) => m.cmd === COMMAND_STARTED_MESSAGE_CMD)).toBe(true));
    const { id } = sent.find((m) => m.cmd === COMMAND_STARTED_MESSAGE_CMD)!.data;
    RunningCommands.write(id, 'yes\r');

    expect(await result).toMatchObject({ exitCode: 0, status: 'success' });
    expect((await result).data).toContain('answer=yes');
    expect(sent.at(-1)).toMatchObject({ cmd: COMMAND_FINISHED_MESSAGE_CMD, data: { exitCode: 0, id } });
  });

  it('Stops a SequentialPty command', async () => {
    const pty = new SequentialPty();
    const startedAt = Date.now();
    const result = pty.spawnSafe('sleep 30');

    await vi.waitFor(() => expect(sent.some((m) => m.cmd === COMMAND_STARTED_MESSAGE_CMD)).toBe(true));
    RunningCommands.stop(sent.find((m) => m.cmd === COMMAND_STARTED_MESSAGE_CMD)!.data.id);

    expect(await result).toMatchObject({ status: 'error' });
    expect(Date.now() - startedAt).toBeLessThan(10_000);
  }, 15_000);
});
