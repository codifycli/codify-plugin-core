import { LinuxDistro } from '@codifycli/schemas';

/** The fields of /etc/os-release that tell distros apart. */
export interface OsRelease {
  /** `ID=`: arch, endeavouros, ubuntu... */
  id?: string;
  /** `ID_LIKE=`: the distros it is based on, ex: ["arch"] on EndeavourOS, ["ubuntu", "debian"] on Mint. */
  idLike: string[];
}

export const OS_RELEASE_PATHS = ['/etc/os-release', '/usr/lib/os-release'];

function valueAfter(line: string, prefix: string): string {
  return line.slice(prefix.length).trim().replaceAll(/^["']|["']$/g, '').toLowerCase();
}

/** Parses the `ID` and `ID_LIKE` lines of an os-release file. Values may be quoted. */
export function parseOsRelease(contents: string): OsRelease {
  const result: OsRelease = { idLike: [] };
  for (const rawLine of contents.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('ID=')) {
      result.id = valueAfter(line, 'ID=') || undefined;
    } else if (line.startsWith('ID_LIKE=')) {
      result.idLike = valueAfter(line, 'ID_LIKE=').split(/\s+/).filter(Boolean);
    }
  }

  return result;
}

/** The `LinuxDistro` of an os-release `ID`, or undefined when the schemas don't know it. */
export function toLinuxDistro(id: string | undefined): LinuxDistro | undefined {
  return id && (Object.values(LinuxDistro) as string[]).includes(id) ? id as LinuxDistro : undefined;
}

/** Arch Linux and the distros built on it (Manjaro, EndeavourOS, CachyOS, Garuda...), which all use pacman. */
export function isArchFamily(osRelease: OsRelease): boolean {
  return osRelease.id === 'arch' || osRelease.idLike.includes('arch');
}
