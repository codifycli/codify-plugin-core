import { LinuxDistro } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import { isArchFamily, parseOsRelease, toLinuxDistro } from './os-release.js';

describe('os-release', () => {
  it('parses ID and ID_LIKE, quoted or not', () => {
    expect(parseOsRelease('NAME="Arch Linux"\nID=arch\nBUILD_ID=rolling\n')).toEqual({ id: 'arch', idLike: [] });
    expect(parseOsRelease('NAME=EndeavourOS\nID="endeavouros"\nID_LIKE="arch"\n')).toEqual({ id: 'endeavouros', idLike: ['arch'] });
    expect(parseOsRelease('ID=linuxmint\nID_LIKE="ubuntu debian"\n')).toEqual({ id: 'linuxmint', idLike: ['ubuntu', 'debian'] });
    expect(parseOsRelease('VERSION_ID="24.04"\n')).toEqual({ id: undefined, idLike: [] });
  });

  it('does not mistake VERSION_ID or other *_ID lines for ID', () => {
    expect(parseOsRelease('VERSION_ID=9\nPLATFORM_ID="platform:el9"\nID=rhel\n').id).toBe('rhel');
  });

  it('recognises Arch and the distros based on it', () => {
    expect(isArchFamily(parseOsRelease('ID=arch'))).toBe(true);
    expect(isArchFamily(parseOsRelease('ID=manjaro\nID_LIKE=arch'))).toBe(true);
    expect(isArchFamily(parseOsRelease('ID=cachyos\nID_LIKE=arch'))).toBe(true);
    expect(isArchFamily(parseOsRelease('ID=ubuntu\nID_LIKE=debian'))).toBe(false);
  });

  it('maps known ids to LinuxDistro', () => {
    expect(toLinuxDistro('endeavouros')).toBe(LinuxDistro.ENDEAVOUROS);
    expect(toLinuxDistro('arch')).toBe(LinuxDistro.ARCH);
    expect(toLinuxDistro('nixos')).toBeUndefined();
    expect(toLinuxDistro(undefined)).toBeUndefined();
  });
});
