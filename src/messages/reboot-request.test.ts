import { afterEach, describe, expect, it, vi } from 'vitest';

import { REBOOT_REQUEST_MESSAGE_CMD, RebootRequests, requestReboot } from './reboot-request.js';

describe('requestReboot', () => {
  const originalSend = process.send;
  const originalConnected = Object.getOwnPropertyDescriptor(process, 'connected');

  afterEach(() => {
    process.send = originalSend;
    if (originalConnected) Object.defineProperty(process, 'connected', originalConnected);
    RebootRequests.finishApply();
  });

  it('sends the resource being applied and the reason, without waiting for a reply', () => {
    const send = vi.fn();
    process.send = send as any;
    Object.defineProperty(process, 'connected', { configurable: true, value: true });

    RebootRequests.startApply('wsl');
    expect(RebootRequests.wasRequested()).toBe(false);
    requestReboot('Enabling the Virtual Machine Platform needs a restart.');

    expect(RebootRequests.wasRequested()).toBe(true);
    expect(send).toHaveBeenCalledWith({
      cmd: REBOOT_REQUEST_MESSAGE_CMD,
      data: { reason: 'Enabling the Virtual Machine Platform needs a restart.', resourceType: 'wsl' },
      requestId: expect.any(String),
    });

    // The next resource starts without it
    RebootRequests.startApply('git');
    expect(RebootRequests.wasRequested()).toBe(false);
  });

  it('does nothing without an IPC channel', () => {
    process.send = undefined;
    expect(() => requestReboot('x')).not.toThrow();
  });
});
