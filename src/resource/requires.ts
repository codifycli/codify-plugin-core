import { OS, ResourceOs } from '@codifycli/schemas';
import os from 'node:os';

/**
 * What a resource requires on each operating system, keyed like the `os` field of a config (`macOS`, `linux`,
 * `windows`). An OS that isn't listed requires nothing.
 */
export type RequiresByOs = Partial<Record<`${ResourceOs}`, string[]>>;

/** `requires` in ResourceSettings: the same types on every OS, or a list per OS. */
export type Requires = string[] | RequiresByOs;

const RESOURCE_OS: Record<OS, ResourceOs> = {
  [OS.Darwin]: ResourceOs.MACOS,
  [OS.Linux]: ResourceOs.LINUX,
  [OS.Windows]: ResourceOs.WINDOWS,
};

/** The OS this process runs on, as a config's `os` value. */
export function currentResourceOs(): ResourceOs | undefined {
  return RESOURCE_OS[os.type() as OS];
}

/** The types required on `resourceOs`. */
export function requiresOn(requires: Requires | undefined, resourceOs: ResourceOs | undefined): string[] {
  if (!requires) {
    return [];
  }

  if (Array.isArray(requires)) {
    return [...requires];
  }

  return resourceOs ? [...(requires[resourceOs] ?? [])] : [];
}

/**
 * `requires` for every OS the resource supports, for metadata that isn't tied to the machine it's collected on (the
 * registry). OSes without requirements are left out, so `{}` means nothing is required.
 */
export function requiresByOs(requires: Requires | undefined, operatingSystems: OS[] | undefined): RequiresByOs {
  const result: RequiresByOs = {};
  // Resources defined in plain JavaScript (tests, older plugins) may leave operatingSystems out
  for (const operatingSystem of operatingSystems ?? []) {
    const resourceOs = RESOURCE_OS[operatingSystem];
    const types = requiresOn(requires, resourceOs);
    if (resourceOs && types.length > 0) {
      result[resourceOs] = types;
    }
  }

  return result;
}
