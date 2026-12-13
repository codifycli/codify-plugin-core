import { ReleaseCache } from '../utils/release-cache.js';
import {
  NewestReleases,
  isNumericVersion,
  isVersionRange,
  labelVersion,
  labelVersions,
  newestOf,
  resolveVersion,
} from '../utils/versions.js';
import { ParsedParameterSetting, ParsedVersionSetting } from './parsed-parameter-setting.js';
import { VersionReleases } from './resource-settings.js';

interface ReleaseList {
  versions: string[];
  lts: string[];
  latest?: string;
}

/** The value to use, or `defer`: it can't be worked out now and reaches the resource (or the apply) as written. */
type Resolution = 'defer' | { value: string };

/**
 * The version handling of one plan, import or apply. Plan and import share {@link label}; plan also runs
 * {@link resolve}, and apply {@link resolveForApply} for what the plan couldn't resolve.
 *
 * Which hook answers a question (see VersionHooks):
 * - the newest release: a cached full list, else `latest()`, else the list from `releases()`
 * - the newest LTS release: `lts()` when it's a function, else the LTS releases of `releases()`
 * - whether a release exists: a cached full list, else `exists()`, else the list from `releases()`
 * - a range or partial version: the list from `releases()`
 *
 * Answers go through {@link ReleaseCache}, and nothing is looked up for values what's installed already fits.
 */
export class VersionParameters {
  private readonly params: Map<string, ParsedVersionSetting>;

  constructor(
    private readonly resourceType: string,
    parameterSettings: Record<string, ParsedParameterSetting>,
    private readonly identifyingParameters: string[] = [],
  ) {
    this.params = new Map(Object.entries(parameterSettings)
      .filter(([, s]) => s.versions !== undefined)
      .map(([name, s]) => [name, s.versions!]));
  }

  /** Error messages for `lts` on parameters whose tool has no LTS releases. */
  validate(parameters: Record<string, unknown> | null): string[] {
    const errors: string[] = [];
    for (const [name, setting] of this.params) {
      if (setting.declared && !setting.hasLts && this.values(parameters?.[name]).includes('lts')) {
        errors.push(`${name}: "lts" isn't supported here, ${this.resourceType} has no LTS releases. Use "latest", "current", a version or a range like >=1.4.`);
      }
    }

    return errors;
  }

  /** Starts the lookups the config is sure to need (latest / lts), so they run while the resource is refreshed. */
  prefetch(desired: Record<string, unknown> | null, config: Record<string, unknown>): void {
    for (const [name, setting] of this.params) {
      const wanted = this.values(desired?.[name]);
      if (setting.declared && wanted.includes('latest')) {
        this.newest(name, setting, config).catch(() => null);
      }

      if (setting.hasLts && wanted.includes('lts')) {
        this.newestLts(name, setting, config).catch(() => null);
      }
    }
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

      const newest = await this.newestForLabel(name, setting, this.values(wanted), this.values(current[name]), config);
      current[name] = setting.isArray
        ? labelVersions(wanted, current[name], newest)
        : labelVersion(wanted, current[name], newest);
    }
  }

  /**
   * Plan: replaces the desired values (in place) that nothing in `currentArray` fits with the release to install, and
   * checks that release numbers to install exist. Values that can't be looked up are left for the apply. Throws when
   * no release matches a value.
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
      if (wanted === undefined || wanted === null || !setting.declared) {
        continue;
      }

      const met = new Set((currentArray ?? []).flatMap((c) => this.values(c[name])));
      desired[name] = await this.mapValues(wanted, async (v) => (met.has(v) ? v : this.resolveOrKeep(name, setting, v, config, true)));
    }
  }

  /**
   * Apply: the value to hand to the resource for `name`. Resolves what the plan left as written (the tool that lists
   * the releases may only be installed now). Entries already in `previous` are left alone.
   */
  async resolveForApply(name: string, value: unknown, previous: unknown, config: Record<string, unknown>): Promise<unknown> {
    const setting = this.params.get(name);
    if (!setting?.declared || value === undefined || value === null) {
      return value;
    }

    const kept = new Set(this.values(previous));
    return this.mapValues(value, async (v) => (kept.has(v) ? v : this.resolveOrKeep(name, setting, v, config, false)));
  }

  private async resolveOrKeep(name: string, setting: ParsedVersionSetting, value: string, config: Record<string, unknown>, isPlan: boolean): Promise<string> {
    const resolution = await this.resolveValue(name, setting, value, config, isPlan);
    return resolution === 'defer' ? value : resolution.value;
  }

  private async resolveValue(name: string, setting: ParsedVersionSetting, value: string, config: Record<string, unknown>, isPlan: boolean): Promise<Resolution> {
    const found = (v: null | string): Resolution => (v ? { value: v } : 'defer');

    switch (value) {
      case 'latest': {
        return found(await this.newest(name, setting, config));
      }

      case 'lts': {
        return found(await this.newestLts(name, setting, config));
      }

      case 'current': {
        // Nothing is installed (else current would be met): the newest LTS release, else the newest release
        return found((setting.hasLts ? await this.newestLts(name, setting, config) : null) ?? await this.newest(name, setting, config));
      }
    }

    if (isVersionRange(value) || isPartialVersion(value)) {
      const list = await this.list(name, setting, config);
      if (!list) {
        return 'defer';
      }

      const release = resolveVersion(value, { releases: list.versions, ltsReleases: list.lts });
      if (!release) {
        throw new Error(`${name}: no release matches "${value}".${suggestion(value, list)}`);
      }

      return { value: release };
    }

    // A full release number or a name: checked during the plan, passed as written during the apply
    if (isPlan && (await this.exists(name, setting, value, config)) === false) {
      const list = setting.hooks.releases ? await this.list(name, setting, config) : null;
      throw new Error(`${name}: "${value}" doesn't exist.${list ? suggestion(value, list) : ''}`);
    }

    return { value };
  }

  private async newestForLabel(
    name: string,
    setting: ParsedVersionSetting,
    wanted: string[],
    installed: string[],
    config: Record<string, unknown>,
  ): Promise<NewestReleases | undefined> {
    // Parameters without hooks keep their own handling of keywords (the value is only matched as written)
    if (!setting.declared) {
      return undefined;
    }

    const newestInstalled = newestOf(installed.filter((v) => isNumericVersion(v)));
    return {
      // Without a way to find the newest release (or offline), the newest installed version counts as it:
      // latest is then kept like current instead of planning a change on every run
      latest: wanted.includes('latest') ? (await this.newest(name, setting, config)) ?? newestInstalled : undefined,
      lts: wanted.includes('lts') && setting.hasLts ? (await this.newestLts(name, setting, config)) ?? newestInstalled : undefined,
    };
  }

  private async newest(name: string, setting: ParsedVersionSetting, config: Record<string, unknown>): Promise<null | string> {
    const cached = await this.cache(name, config).peek<ReleaseList>('releases');
    if (cached) {
      return cached.latest ?? newestPlain(cached.versions);
    }

    if (setting.hooks.latest) {
      const { latest } = setting.hooks;
      return this.cache(name, config).get('latest', () => latest(config));
    }

    const list = await this.list(name, setting, config);
    return list ? list.latest ?? newestPlain(list.versions) : null;
  }

  private async newestLts(name: string, setting: ParsedVersionSetting, config: Record<string, unknown>): Promise<null | string> {
    const { lts } = setting.hooks;
    if (typeof lts === 'function') {
      return this.cache(name, config).get('lts', () => lts(config));
    }

    if (lts === true) {
      const list = await this.list(name, setting, config);
      return list ? newestPlain(list.lts) : null;
    }

    return null;
  }

  /** True / false when known, null when it can't be checked. */
  private async exists(name: string, setting: ParsedVersionSetting, version: string, config: Record<string, unknown>): Promise<boolean | null> {
    const cached = await this.cache(name, config).peek<ReleaseList>('releases');
    if (cached) {
      return includesVersion(cached.versions, version);
    }

    if (setting.hooks.exists) {
      const { exists } = setting.hooks;
      return this.cache(name, config).get(`exists:${version}`, () => exists(version, config));
    }

    const list = await this.list(name, setting, config);
    return list ? includesVersion(list.versions, version) : null;
  }

  private async list(name: string, setting: ParsedVersionSetting, config: Record<string, unknown>): Promise<ReleaseList | null> {
    const { releases } = setting.hooks;
    if (!releases) {
      return null;
    }

    const list = await this.cache(name, config).get('releases', async () => normalize(await releases(config)));
    return list && list.versions.length > 0 ? list : null;
  }

  private cache(name: string, config: Record<string, unknown>): ReleaseCache {
    // Releases can depend on an identifying parameter (asdf-plugin's plugin), so it's part of the key
    const identity = this.identifyingParameters.map((p) => String(config[p] ?? '')).filter(Boolean);
    return new ReleaseCache([this.resourceType, name, ...identity].join('.'));
  }

  private async mapValues(value: unknown, fn: (v: string) => Promise<string>): Promise<unknown> {
    if (typeof value === 'string') {
      return fn(value);
    }

    if (!Array.isArray(value)) {
      return value;
    }

    const mapped = await Promise.all(value.map((v) => (typeof v === 'string' ? fn(v) : v)));
    return [...new Set(mapped)];
  }

  private values(value: unknown): string[] {
    if (typeof value === 'string') {
      return [value];
    }

    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  }
}

function normalize(result: VersionReleases): ReleaseList {
  return Array.isArray(result)
    ? { versions: result, lts: [] }
    : { versions: result.versions, lts: result.lts ?? [], latest: result.latest };
}

/** `22` or `1.10`: a release line, not a release. Full release numbers have three or more segments. */
function isPartialVersion(value: string): boolean {
  return isNumericVersion(value) && value.replace(/^v/, '').split('.').length < 3;
}

function newestPlain(versions: string[]): null | string {
  return newestOf(versions.filter((v) => isNumericVersion(v)));
}

function stripV(version: string): string {
  return version.startsWith('v') ? version.slice(1) : version;
}

function includesVersion(versions: string[], version: string): boolean {
  return versions.some((v) => stripV(v) === stripV(version));
}

/** " The newest 1.9.x is 1.9.8." for the closest release line that exists, else " The newest is 2.0.0." */
function suggestion(value: string, list: ReleaseList): string {
  const segments = value.replace(/^v/, '').split('.');
  for (let length = Math.min(segments.length - 1, 2); length > 0; length--) {
    const line = segments.slice(0, length).join('.');
    const newestInLine = newestPlain(list.versions.filter((v) => v.replace(/^v/, '').startsWith(`${line}.`)));
    if (newestInLine) {
      return ` The newest ${line}.x is ${newestInLine}.`;
    }
  }

  const newest = newestPlain(list.versions);
  return newest ? ` The newest is ${newest}.` : '';
}
