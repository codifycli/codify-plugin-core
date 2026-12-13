import {
  NewestReleases,
  isVersionKeyword,
  isVersionRange,
  labelVersion,
  labelVersions,
  newestOf,
  resolveVersion,
} from '../utils/versions.js';
import { ParsedParameterSetting, ParsedVersionSetting } from './parsed-parameter-setting.js';

interface Releases {
  releases: string[];
  ltsReleases: string[];
}

/**
 * The version handling of one plan or import, shared by both so they behave the same:
 *
 * 1. {@link label}: after refresh, report each version parameter with the config's wording when what's installed fits
 *    it (`>=1.4` for an installed 1.10.5), otherwise the installed version. Plan then compares strings, import writes
 *    the result as is.
 * 2. {@link resolve} (plan only, it's the plan deciding what to install): replace the desired values nothing installed
 *    fits with a concrete release, so the plan shows it and the resource receives a release number.
 *
 * Releases are fetched at most once per parameter, and only when a keyword or range needs them.
 */
export class VersionParameters {
  private readonly params: Array<[string, ParsedVersionSetting]>;
  private readonly releaseCache = new Map<string, Promise<Releases | null>>();

  constructor(parameterSettings: Record<string, ParsedParameterSetting>) {
    this.params = Object.entries(parameterSettings)
      .filter(([, s]) => s.versions !== undefined)
      .map(([name, s]) => [name, s.versions!]);
  }

  /** Error messages for keywords and ranges the parameters don't accept (only checked when they declare `versions`). */
  validate(parameters: Record<string, unknown> | null): string[] {
    const errors: string[] = [];

    for (const [name, setting] of this.params) {
      if (!setting.declared) {
        continue;
      }

      for (const value of this.values(parameters?.[name])) {
        if (isVersionKeyword(value) && !setting.keywords.includes(value)) {
          errors.push(`${name}: "${value}" isn't supported here. Use a version${setting.ranges ? ', a range like >=1.4' : ''} or one of: ${setting.keywords.join(', ')}.`);
        } else if (isVersionRange(value) && !setting.ranges) {
          errors.push(`${name}: version ranges like "${value}" aren't supported here. Use a version or one of: ${setting.keywords.join(', ')}.`);
        }
      }
    }

    return errors;
  }

  /** Rewrites the version parameters of `current` (in place) with the wording of `desired` where they fit it. */
  async label(current: Record<string, unknown>, desired: Record<string, unknown> | null, config: Record<string, unknown>): Promise<void> {
    if (!desired) {
      return;
    }

    for (const [name, setting] of this.params) {
      const wanted = desired[name];
      if (wanted === undefined || wanted === null || current[name] === undefined || current[name] === null) {
        continue;
      }

      const newest = await this.newest(name, setting, this.values(wanted), this.values(current[name]), config);
      current[name] = setting.isArray
        ? labelVersions(wanted, current[name], newest)
        : labelVersion(wanted, current[name], newest);
    }
  }

  /**
   * Replaces the desired values (in place) that nothing in `currentArray` fits with the release to install. Only for
   * parameters with `releases`; the others keep the value as written. Throws when nothing can be installed for a value.
   */
  async resolve(
    desired: Record<string, unknown> | null,
    currentArray: Array<Record<string, unknown>> | null,
    config: Record<string, unknown>,
  ): Promise<void> {
    if (!desired) {
      return;
    }

    for (const [name, setting] of this.params) {
      const wanted = desired[name];
      if (wanted === undefined || wanted === null || !setting.releases) {
        continue;
      }

      const labelled = new Set((currentArray ?? []).flatMap((c) => this.values(c[name])));
      const unmet = this.values(wanted).filter((v) => !labelled.has(v));
      if (unmet.length === 0) {
        continue;
      }

      const releases = await this.fetchReleases(name, setting, config);
      if (!releases) {
        throw new Error(`${name}: unable to look up the available releases to resolve ${unmet.map((v) => `"${v}"`).join(', ')}. Check the network connection and try again.`);
      }

      const resolved = new Map(unmet.map((v) => [v, resolveVersion(v, releases)]));
      const missing = [...resolved].filter(([, r]) => r === null).map(([v]) => `"${v}"`);
      if (missing.length > 0) {
        throw new Error(`${name}: no release matches ${missing.join(', ')}.`);
      }

      desired[name] = setting.isArray
        ? [...new Set((wanted as unknown[]).map((v) => (typeof v === 'string' && resolved.has(v) ? resolved.get(v) : v)))]
        : resolved.get(wanted as string);
    }
  }

  private async newest(
    name: string,
    setting: ParsedVersionSetting,
    wanted: string[],
    installed: string[],
    config: Record<string, unknown>,
  ): Promise<NewestReleases | undefined> {
    if (!setting.releases || (!wanted.includes('latest') && !wanted.includes('lts'))) {
      return undefined;
    }

    const releases = await this.fetchReleases(name, setting, config);
    if (!releases) {
      // Offline: assume the newest installed version is still the newest release, so the plan doesn't fail
      const newestInstalled = newestOf(installed.filter((r) => /^v?\d+(\.\d+)*$/.test(r)));
      return { latest: newestInstalled, lts: newestInstalled };
    }

    return {
      latest: newestOf(releases.releases.filter((r) => /^v?\d+(\.\d+)*$/.test(r))),
      lts: newestOf(releases.ltsReleases.filter((r) => /^v?\d+(\.\d+)*$/.test(r))),
    };
  }

  private fetchReleases(name: string, setting: ParsedVersionSetting, config: Record<string, unknown>): Promise<Releases | null> {
    if (!setting.releases) {
      return Promise.resolve(null);
    }

    if (!this.releaseCache.has(name)) {
      this.releaseCache.set(name, (async () => {
        try {
          const [releases, ltsReleases] = await Promise.all([
            setting.releases!(config),
            setting.ltsReleases ? setting.ltsReleases(config) : Promise.resolve([]),
          ]);

          return releases.length > 0 ? { releases, ltsReleases } : null;
        } catch {
          return null;
        }
      })());
    }

    return this.releaseCache.get(name)!;
  }

  private values(value: unknown): string[] {
    if (typeof value === 'string') {
      return [value];
    }

    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  }
}
