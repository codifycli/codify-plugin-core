import semver from 'semver';

/**
 * Keywords a version parameter can hold instead of a version:
 * - `current`: whatever is installed. Only installs something (the newest LTS, else the newest release) when nothing is.
 * - `latest`: the newest release. Rolling: a newer release makes the plan upgrade.
 * - `lts`: the newest long term support release. Rolling like `latest`.
 */
export const VERSION_KEYWORDS = ['current', 'latest', 'lts'] as const;
export type VersionKeyword = typeof VERSION_KEYWORDS[number];

/** The newest releases, used to tell whether an installed version is still `latest` / `lts`. */
export interface NewestReleases {
  latest?: null | string;
  lts?: null | string;
}

const NUMERIC_VERSION = /^v?\d+(\.\d+)*$/;
// Operators, wildcards and release numbers only: names with letters (`16.3 Beta`) and exact pre-releases
// (`25.2.0-rc.1`) are not ranges, even though semver would read some of them as one
const RANGE_OPERATOR = /[\s*<=>X^x|~-]/;
const RANGE_CHARACTERS = /^[\d\s*.<=>X^vx|~-]+$/;

export function isVersionKeyword(value: unknown): value is VersionKeyword {
  return typeof value === 'string' && (VERSION_KEYWORDS as readonly string[]).includes(value);
}

/** A plain release number: digits and dots with an optional leading v (`22`, `1.10.3`, `v3.12`). */
export function isNumericVersion(value: string): boolean {
  return NUMERIC_VERSION.test(value);
}

/**
 * An npm style range (`>=1.4`, `^22`, `22.x`, `>=20 <23`). Plain release numbers (`22`, `1.10`) are not ranges: they
 * match by segment (see {@link versionMatches}).
 */
export function isVersionRange(value: string): boolean {
  if (isVersionKeyword(value) || isNumericVersion(value)) {
    return false;
  }

  return RANGE_OPERATOR.test(value)
    && RANGE_CHARACTERS.test(value)
    && semver.valid(value, { loose: true }) === null
    && semver.validRange(value, { loose: true }) !== null;
}

/**
 * Orders two versions newest first friendly: negative when `a` is older than `b`. Numeric segments are compared as
 * numbers (`1.10.0` > `1.9.3`), a leading v is ignored and other segments fall back to string comparison.
 */
export function compareVersions(a: string, b: string): number {
  const as = stripV(a).split(/[.-]/);
  const bs = stripV(b).split(/[.-]/);

  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const x = as[i];
    const y = bs[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;

    const xn = Number(x);
    const yn = Number(y);
    if (!Number.isNaN(xn) && !Number.isNaN(yn)) {
      if (xn !== yn) return xn - yn;
      continue;
    }

    if (x !== y) return x < y ? -1 : 1;
  }

  return 0;
}

/**
 * Whether the installed version `installed` satisfies the desired `spec`:
 * - `current`: always
 * - `latest` / `lts`: when it is the newest (LTS) release in `newest`. Without it only the keyword itself matches.
 * - a range (`>=1.4`): when the installed version is a plain release number inside it
 * - a release number (`22`, `1.10`, `1.10.3`): segment by segment, so `1.10` matches `1.10.3` but not `1.1.0`
 * - anything else (`miniconda3-latest`, `16.3 Beta`): exact match
 */
export function versionMatches(spec: string, installed: string, newest?: NewestReleases): boolean {
  if (spec === installed) {
    return true;
  }

  if (spec === 'current') {
    return true;
  }

  if (spec === 'latest' || spec === 'lts') {
    const target = newest?.[spec];
    return Boolean(target) && sameVersion(target!, installed);
  }

  if (isVersionRange(spec)) {
    if (!isNumericVersion(installed)) {
      return false;
    }

    const coerced = semver.coerce(stripV(installed));
    return coerced !== null && semver.satisfies(coerced, spec, { loose: true });
  }

  if (isNumericVersion(spec) && isNumericVersion(installed)) {
    const wanted = stripV(spec).split('.');
    const have = stripV(installed).split('.');
    return wanted.length <= have.length && wanted.every((segment, i) => Number(segment) === Number(have[i]));
  }

  return false;
}

/**
 * The value to report for a scalar version parameter: the desired wording when the installed version satisfies it,
 * otherwise the installed version. Plan then compares strings, and import keeps the user's wording.
 */
export function labelVersion(desired: unknown, installed: unknown, newest?: NewestReleases): unknown {
  if (typeof desired !== 'string' || typeof installed !== 'string') {
    return installed;
  }

  return versionMatches(desired, installed, newest) ? desired : installed;
}

/**
 * The value to report for a list of versions. Each desired entry claims one installed version (the newest one that
 * satisfies it) and that version is reported with the entry's wording. Installed versions no entry claims are reported
 * as they are (this is also what an import without a config gets). One installed version can satisfy several entries
 * (`['latest', '25.2.1']`), it is then reported once per entry.
 */
export function labelVersions(desired: unknown, installed: unknown, newest?: NewestReleases): unknown {
  if (!Array.isArray(installed) || !Array.isArray(desired)) {
    return installed;
  }

  const entries = [...new Set(desired.filter((d): d is string => typeof d === 'string'))];
  const labels: string[][] = installed.map(() => []);

  for (const entry of entries) {
    const idx = bestMatch(entry, installed, newest);
    if (idx !== -1) {
      labels[idx].push(entry);
    }
  }

  return installed.flatMap((version, idx) => labels[idx].length > 0 ? labels[idx] : [version]);
}

/**
 * The installed version a desired entry refers to, or null. Used to find what to remove for an entry.
 */
export function matchInstalledVersion(spec: string, installed: string[], newest?: NewestReleases): null | string {
  const idx = bestMatch(spec, installed, newest);
  return idx === -1 ? null : installed[idx];
}

export interface ResolveVersionOptions {
  /** Releases, in any order. Pre-releases and other non numeric names are only picked by an exact match. */
  releases: string[];

  /** LTS releases, when the tool has them. Keywords and ranges prefer these. */
  ltsReleases?: string[];
}

/**
 * The concrete release to install for `spec`, or null when none of the releases fits.
 * - `latest`: the newest release. `lts`: the newest LTS release.
 * - `current` (nothing installed): the newest LTS release, else the newest release.
 * - a range: the newest LTS release inside it, else the newest release inside it.
 * - a release number: that release if it exists, else the newest release starting with it (`22` → `22.12.0`).
 * - anything else: itself if it is one of the releases.
 */
export function resolveVersion(spec: string, { releases, ltsReleases }: ResolveVersionOptions): null | string {
  const stable = releases.filter((r) => isNumericVersion(r));
  const stableLts = (ltsReleases ?? []).filter((r) => isNumericVersion(r));

  switch (spec) {
    case 'latest': {
      return newestOf(stable);
    }

    case 'lts': {
      return newestOf(stableLts);
    }

    case 'current': {
      return newestOf(stableLts) ?? newestOf(stable);
    }
  }

  if (isVersionRange(spec)) {
    const fits = (v: string) => versionMatches(spec, v);
    return newestOf(stableLts.filter((v) => fits(v))) ?? newestOf(stable.filter((v) => fits(v)));
  }

  if (isNumericVersion(spec)) {
    const exact = releases.find((r) => sameVersion(r, spec));
    if (exact) {
      return exact;
    }

    return newestOf(stable.filter((r) => versionMatches(spec, r)));
  }

  return releases.includes(spec) ? spec : null;
}

/** The newest version in the list, or null when it is empty. */
export function newestOf(versions: string[]): null | string {
  if (versions.length === 0) {
    return null;
  }

  return versions.reduce((a, b) => compareVersions(a, b) >= 0 ? a : b);
}

function bestMatch(spec: string, installed: string[], newest?: NewestReleases): number {
  // An installed entry that already carries the desired wording (a resource that labels its own values) is the match
  const verbatim = installed.indexOf(spec);
  if (verbatim !== -1) {
    return verbatim;
  }

  let best = -1;
  for (const [idx, version] of installed.entries()) {
    // Values a resource already labelled (another entry's keyword or range) aren't versions to match against
    if (typeof version !== 'string' || isVersionKeyword(version) || isVersionRange(version)
      || !versionMatches(spec, version, newest)) {
      continue;
    }

    if (best === -1 || compareVersions(version, installed[best]) > 0) {
      best = idx;
    }
  }

  return best;
}

function sameVersion(a: string, b: string): boolean {
  return stripV(a) === stripV(b);
}

function stripV(version: string): string {
  return version.startsWith('v') ? version.slice(1) : version;
}
