import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OUTPUT_MESSAGE_CMD, sendStdoutOverIpc } from './stdout-over-ipc.js';

describe('sendStdoutOverIpc', () => {
  const originalSend = process.send;
  const originalConnected = Object.getOwnPropertyDescriptor(process, 'connected');
  let sent: Array<{ cmd: string; data: any; requestId: string }>;
  let restore: () => void;

  beforeEach(() => {
    sent = [];
    process.send = ((message: any) => {
      sent.push(message);
      return true;
    }) as typeof process.send;
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    restore = sendStdoutOverIpc();
  });

  afterEach(() => {
    restore();
    process.send = originalSend;
    if (originalConnected) {
      Object.defineProperty(process, 'connected', originalConnected);
    } else {
      delete (process as any).connected;
    }
  });

  const output = () => sent.filter((m) => m.cmd === OUTPUT_MESSAGE_CMD).map((m) => m.data.data).join('');

  it('Sends stdout as messages, in order with the other messages, unchanged', () => {
    const text = 'Downloading \u001B[32mgit\u001B[0m ⠼ 42%\r"q" \'s\' \\ $HOME `x` %s \u0000 🍺\n';
    process.stdout.write(text);
    process.send!({ cmd: 'apply_Response', data: {}, requestId: '1' });
    process.stdout.write('after\n');

    expect(sent.map((m) => m.cmd)).toEqual([OUTPUT_MESSAGE_CMD, 'apply_Response', OUTPUT_MESSAGE_CMD]);
    expect(output()).toEqual(`${text}after\n`);
    expect(sent[0]).toEqual({ cmd: OUTPUT_MESSAGE_CMD, data: { data: text }, requestId: '' });
  });

  it('Keeps characters split between byte chunks', () => {
    const bytes = Buffer.from('beer 🍺 done\n');
    const split = bytes.indexOf(Buffer.from('🍺')) + 2;
    process.stdout.write(bytes.subarray(0, split));
    process.stdout.write(bytes.subarray(split));

    expect(output()).toEqual('beer 🍺 done\n');
  });

  it('Calls the write callback', async () => {
    await new Promise<void>((resolve) => {
      process.stdout.write('x', () => resolve());
    });
    await new Promise<void>((resolve) => {
      process.stdout.write('y', 'utf8', () => resolve());
    });

    expect(output()).toEqual('xy');
  });

  it('Falls back to the real stdout when the channel is closed', () => {
    process.send = (() => {
      throw new Error('Channel closed');
    }) as typeof process.send;

    expect(process.stdout.write('')).toBe(true);
  });
});
