import { describe, expect, it } from 'vitest';

import { ConcurrencyLimit } from './promise-queue.js';

describe('ConcurrencyLimit', () => {
  it('runs at most the limit at a time, and everything', async () => {
    const limit = new ConcurrencyLimit(3);
    let running = 0;
    let max = 0;

    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => limit.run(async () => {
      running++;
      max = Math.max(max, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return i;
    })));

    expect(max).toBe(3);
    expect(results).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it('frees the slot when a function throws', async () => {
    const limit = new ConcurrencyLimit(1);
    await expect(limit.run(async () => { throw new Error('x') })).rejects.toThrow('x');
    await expect(limit.run(async () => 'ok')).resolves.toBe('ok');
  });
});
