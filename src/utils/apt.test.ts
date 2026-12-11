import { describe, expect, it } from 'vitest';

import { aptUpdateProblem } from './apt.js';

describe('aptUpdateProblem', () => {
  it('explains a clock that is behind', () => {
    const output = `Hit:1 http://ca.archive.ubuntu.com/ubuntu resolute InRelease
Reading package lists... Done
E: Release file for
http://security.ubuntu.com/ubuntu/dists/resolute-security/InRelease is
not valid yet (invalid for another 9h 27min 54s). Updates for this
repository will not be applied.`;
    expect(aptUpdateProblem(output)).toContain('The clock of this machine is behind');
    expect(aptUpdateProblem(output)).toContain('sudo timedatectl set-ntp true');
  });

  it('keeps only the error lines, joined back together', () => {
    const output = `0% [Working]
Get:1 https://example.com stable InRelease
Reading package lists... 99%Reading package lists... Done
E: Failed to fetch https://example.com/dists/stable/InRelease  404
Not Found
W: Some index files failed to download.`;
    expect(aptUpdateProblem(output)).toBe('E: Failed to fetch https://example.com/dists/stable/InRelease 404 Not Found');
  });

  it('falls back to the last lines', () => {
    expect(aptUpdateProblem('a\nb\nc\nd')).toBe('b\nc\nd');
  });
});
