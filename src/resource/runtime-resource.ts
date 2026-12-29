import { ResourceJson, ResourceOperation, StringIndexedObject } from '@codifycli/schemas';

import { tildify } from '../utils/functions.js';
import { isNumericVersion, isVersionKeyword, matchInstalledVersion, newestOf, versionMatches } from '../utils/versions.js';
import { ProviderAccess, ProviderPlan, Resolution, ResolveContext, VirtualResource } from './virtual-resource.js';

/** A resource that installs versions of the runtime (ex: nvm for node). */
export interface RuntimeProvider {
  type: string;
  /** The list parameter that holds the versions (ex: nodeVersions) */
  versions: string;
  /**
   * The parameter that holds the default version (ex: global). Set to `current`, which keeps the default unless it
   * doesn't fit the version, and left out when the user declares the provider: their config owns the default.
   */
  default?: string;
  /** Parameters that make the provider install this runtime (ex: { tool: 'node' } for mise-tool) */
  parameters?: Record<string, unknown>;
  /**
   * How the provider writes the version (ex: `temurin-21` for mise's java). Defaults to the config's version.
   */
  version?: (config: RuntimeConfig) => string;
  /**
   * Whether the provider can install this config (ex: mise-tool takes no ranges, jenv only OpenJDK). Defaults to every
   * config
   */
  accepts?: (version: string, config: RuntimeConfig) => boolean;
  /**
   * Whether what the provider installs can satisfy the config at all (ex: jenv only installs OpenJDK, so its Java 21
   * isn't a Temurin 21). Checked before a declared provider counts as covering the config. Defaults to always
   */
  matches?: (config: RuntimeConfig) => boolean;
  /**
   * Only install with it when the project declares it (ex: mise-tool, whose versions replace the tool's global
   * versions). It is still checked for a version that fits.
   */
  onlyWhenDeclared?: boolean;
}

export interface RuntimeConfig extends StringIndexedObject {
  /** A release (`22`, `22.12.0`), a range (`>=22.12`) or a keyword (`current`, `lts`, `latest`) */
  version?: string;
}

/** The releases the rolling keywords point to now */
export interface RuntimeReleases {
  latest?: string;
  lts?: string;
}

/** Where the runtime on PATH comes from */
export interface InstalledRuntime {
  version: string;
  /** The executable's path, shown to the user */
  path?: string;
  /** What else tells installs apart (ex: the Java distribution, temurin), for {@link RuntimeResource.fits} */
  variant?: string;
}

/**
 * A virtual resource for a language runtime (node, python, ...). It resolves to one of the version managers that can
 * install it, in this order:
 *
 * 1. Nothing, when the runtime on PATH already fits the version ({@link probe}), whatever installed it. `latest` and
 *    `lts` are looked up first ({@link releases}): the release they point to now, on PATH or in any provider, is
 *    nothing to install either.
 * 2. A provider the project declares. Its versions get the version added unless they already cover it, and its default
 *    is left to the user.
 * 3. A provider that already has a fitting version: nothing to install (a note says when it isn't the one on PATH).
 * 4. A provider that is installed.
 * 5. The default provider of this OS ({@link defaultProvider}).
 *
 * For a destroy it resolves to the version, in every provider that has it. Managers are never removed.
 */
export abstract class RuntimeResource<T extends RuntimeConfig> extends VirtualResource<T> {
  /** The version managers that can install the runtime, in order of preference */
  abstract runtimeProviders(): RuntimeProvider[];

  /** The provider type to install with when none is declared or installed, for this machine */
  abstract defaultProvider(): string;

  /** The runtime on PATH (in a shell with the user's rc files), or null when there is none */
  abstract probe(): Promise<InstalledRuntime | null>;

  /**
   * The releases `latest` and `lts` point to now (ex: from nodejs.org's release index). Without it (or when the lookup
   * fails) a rolling keyword is never met by what is installed, and the providers decide. Looked up once per process.
   */
  protected async releases(): Promise<null | RuntimeReleases> {
    return null;
  }

  private releaseLookup?: Promise<null | RuntimeReleases>;

  private async releaseFor(keyword: 'latest' | 'lts'): Promise<string | undefined> {
    this.releaseLookup ??= this.releases().catch(() => null);
    const releases = await this.releaseLookup;
    return releases?.[keyword] ?? undefined;
  }

  /** What the user calls the runtime in messages (ex: Node.js). Defaults to the type */
  protected displayName(): string {
    return this.getSettings().id;
  }

  providerTypes(): string[] {
    return this.runtimeProviders().map((p) => p.type);
  }

  /**
   * Whether what is installed fits the config. Defaults to the version (`latest` and `lts` never do: only the providers
   * know the newest release). Override to check more (ex: the Java distribution).
   */
  protected fits(config: Partial<T>, installed: InstalledRuntime): boolean {
    const version = config.version ?? 'current';
    return !isRolling(version) && versionMatches(version, installed.version);
  }

  /** The runtime and the version in messages (ex: Node.js 22), only the runtime for any version (current) */
  protected named(config: Partial<T>): string {
    const wanted = this.describeWanted(config).trim();
    return wanted === '' || wanted === 'current' ? this.displayName() : `${this.displayName()} ${wanted}`;
  }

  /** The config in messages (ex: 21 (temurin)). Defaults to the version */
  protected describeWanted(config: Partial<T>): string {
    return config.version ?? 'current';
  }

  /**
   * The runtime on PATH, for import and refresh: the version you run now. A declared version it still fits is kept
   * (`>=20`, `lts`, `current`), a release that it doesn't fit becomes the one on PATH with as many parts (`20` → `24`).
   */
  override async current(config: Partial<T>): Promise<null | Partial<T>> {
    const onPath = await this.probe().catch(() => null);
    if (!onPath) {
      return null;
    }

    return { version: currentVersion(config.version, onPath.version) } as Partial<T>;
  }

  async resolve(config: Partial<T>, context: ResolveContext): Promise<Resolution> {
    const providers = this.runtimeProviders().filter((p) => context.providers.supports(p.type));
    const onPath = await this.probe().catch(() => null);

    return context.intent === 'destroy'
      ? this.resolveDestroy(config, providers, context, onPath)
      : this.resolveApply(config, providers, context, onPath);
  }

  /** The provider's config that installs the config's version. `declared`: only the versions and fixed parameters */
  protected providerConfig(provider: RuntimeProvider, config: Partial<T>, declared: boolean): Record<string, unknown> {
    return {
      ...provider.parameters,
      [provider.versions]: [providerVersion(provider, config)],
      ...(provider.default && !declared ? { [provider.default]: 'current' } : {}),
    };
  }

  private async resolveApply(
    config: Partial<T>,
    providers: RuntimeProvider[],
    context: ResolveContext,
    onPath: InstalledRuntime | null,
  ): Promise<Resolution> {
    const name = this.displayName();
    const version = config.version ?? 'current';

    if (onPath && this.fits(config, onPath)) {
      return { satisfied: [{ item: this.getSettings().id, by: describeInstalled(onPath) }] };
    }

    // latest / lts: the release they point to now may already be installed, by any provider
    const release = isRolling(version) ? await this.releaseFor(version as 'latest' | 'lts') : undefined;
    if (release) {
      const concrete = { ...config, version: release } as Partial<T>;
      if (onPath && this.fits(concrete, onPath)) {
        return { satisfied: [{ item: this.getSettings().id, by: `${describeInstalled(onPath)}, the ${version} release` }] };
      }

      const holder = await this.findInstalledRelease(providers, concrete, release, context.providers);
      if (holder) {
        const notes = onPath
          ? [`${name} ${release} (${version}) is installed with ${holder}, but ${this.getSettings().id} on PATH is ${describeInstalled(onPath)}.`]
          : [];
        return { satisfied: [{ item: this.getSettings().id, by: `${release}, the ${version} release (${holder})` }], notes };
      }
    }

    for (const provider of providers) {
      const declared = findDeclared(provider, context.declared);
      if (!declared) {
        continue;
      }

      const declaredVersions = asStrings(declared.parameters[provider.versions]);
      const covers = declaredCovers(declaredVersions, version) || declaredVersions.includes(providerVersion(provider, config));
      if (covers && (provider.matches?.(config) ?? true)) {
        // Nothing to add: the resource is returned so what depends on the virtual resource depends on it
        return {
          resources: [{
            type: provider.type,
            name: declared.core.name,
            parameters: { ...provider.parameters },
            reason: `${this.describeWanted(config)} is in your ${provider.type} config`,
          }],
        };
      }

      // It can't take this config (a range for mise-tool): the next providers may
      if (!accepts(provider, config)) {
        continue;
      }

      const notes: string[] = [];
      const declaredDefault = provider.default ? declared.parameters[provider.default] : undefined;
      if (typeof declaredDefault === 'string' && !declaredCovers([declaredDefault], version)) {
        notes.push(`${this.named(config)} is added to your ${provider.type} config, which keeps ${declaredDefault} as the default.`);
      }

      return {
        resources: [{
          type: provider.type,
          name: declared.core.name,
          parameters: this.providerConfig(provider, config, true),
          reason: `${provider.type} is in your config`,
        }],
        notes,
      };
    }

    const plans = await this.planProviders(providers.filter((p) => accepts(p, config)), config, false, context.providers);

    const hasIt = plans.find(({ plan }) => plan?.operation === ResourceOperation.NOOP);
    if (hasIt) {
      const notes = onPath
        ? [`${this.named(config)} is installed with ${hasIt.provider.type}, but ${this.getSettings().id} on PATH is ${describeInstalled(onPath)}.`]
        : [];
      return { satisfied: [{ item: this.getSettings().id, by: `${this.describeWanted(config)} (${hasIt.provider.type})` }], notes };
    }

    const installed = plans.find(({ plan, provider }) => !provider.onlyWhenDeclared
      && plan && plan.operation !== ResourceOperation.CREATE);
    if (installed) {
      return {
        resources: [{
          type: installed.provider.type,
          parameters: this.providerConfig(installed.provider, config, false),
          reason: `${installed.provider.type} is installed`,
        }],
      };
    }

    const installable = providers.filter((p) => !p.onlyWhenDeclared && accepts(p, config));
    const fallback = installable.find((p) => p.type === this.defaultProvider()) ?? installable[0];
    if (!fallback) {
      throw new Error(`None of the resources that install ${name} (${this.providerTypes().join(', ')}) supports this system.`);
    }

    return {
      resources: [{
        type: fallback.type,
        parameters: this.providerConfig(fallback, config, false),
        reason: `${this.named(config)} isn't installed. ${fallback.type} is the default`,
      }],
    };
  }

  /**
   * Everything the providers have installed, as choices: the user picks what to remove. The version the config matches
   * in each provider is selected (nothing without a version: `codify uninstall node` asks), and is also returned in
   * `resources` for runs that don't ask. Concrete versions (`26.1.0`), never the config's wording: the CLI removes them
   * as items, and an item removal only finds an item as installed. A runtime on PATH no provider has is `unmanaged`.
   */
  private async resolveDestroy(
    config: Partial<T>,
    providers: RuntimeProvider[],
    context: ResolveContext,
    onPath: InstalledRuntime | null,
  ): Promise<Resolution> {
    const version = config.version ?? 'current';
    // Installing isn't needed to remove: only whether its installs can be what the config wants
    const candidates = providers.filter((p) => p.matches?.(config) ?? true);
    // latest / lts: the release they point to now. An install from before a newer release came out is the newest one
    const release = isRolling(version) ? await this.releaseFor(version as 'latest' | 'lts') : undefined;

    const found = await Promise.all(candidates.map(async (provider) => {
      const current = await context.providers.installed(provider.type, { ...provider.parameters }).catch(() => null);
      const installed = asStrings(current?.[provider.versions]);
      const own = providerVersion(provider, config);
      const match = config.version === undefined
        ? null
        : (installed.includes(own)
          ? own
          : matchInstalledVersion(version, installed, release ? { [version]: release } : undefined)
            ?? (isRolling(version) ? newestOf(installed.filter((v) => isNumericVersion(v))) : null));
      return { installed, match, name: findDeclared(provider, context.declared)?.core.name, provider };
    }));
    const holding = found.filter((f) => f.installed.length > 0);

    const managed = holding.some((f) => f.installed.some((v) => onPath && versionMatches(v, onPath.version)));
    const unmanaged = onPath && !managed ? [{ label: describeInstalled(onPath) }] : undefined;

    if (holding.length === 0) {
      const name = this.displayName();
      const managers = providers.map((p) => p.type).join(', ');
      return {
        satisfied: [],
        notes: onPath
          ? [`${name} ${describeInstalled(onPath)} wasn't installed with ${managers} and is left alone.`]
          : [`No ${this.named(config)} installed with ${managers} was found.`],
        unmanaged,
      };
    }

    return {
      satisfied: [],
      resources: holding.filter((f) => f.match).map(({ match, name, provider }) => ({
        type: provider.type,
        name,
        parameters: { ...provider.parameters, [provider.versions]: [match] },
        reason: `${match} is installed with ${provider.type}`,
      })),
      choices: holding.map(({ installed, match, name, provider }) => ({
        type: provider.type,
        name,
        parameters: { ...provider.parameters },
        parameter: provider.versions,
        items: installed.map((value) => ({ value, selected: value === match })),
      })),
      unmanaged,
    };
  }

  /** The first provider (declared or not) whose installs include exactly this release */
  private async findInstalledRelease(
    providers: RuntimeProvider[],
    config: Partial<T>,
    release: string,
    access: ProviderAccess,
  ): Promise<string | undefined> {
    const found = await Promise.all(providers
      .filter((provider) => provider.matches?.(config) ?? true)
      .map(async (provider) => {
        const current = await access.installed(provider.type, { ...provider.parameters }).catch(() => null);
        return asStrings(current?.[provider.versions]).some((v) => isNumericVersion(v) && versionMatches(release, v))
          ? provider.type
          : undefined;
      }));

    return found.find(Boolean);
  }

  private async planProviders(
    providers: RuntimeProvider[],
    config: Partial<T>,
    declared: boolean,
    access: ProviderAccess,
  ): Promise<Array<{ plan: null | ProviderPlan; provider: RuntimeProvider }>> {
    // A provider that can't be planned (its tool fails, a keyword it doesn't support) is left out
    return Promise.all(providers.map(async (provider) => ({
      provider,
      plan: await access.plan(provider.type, this.providerConfig(provider, config, declared)).catch(() => null),
    })));
  }
}

function accepts(provider: RuntimeProvider, config: RuntimeConfig): boolean {
  return provider.accepts?.(config.version ?? 'current', config) ?? true;
}

function providerVersion(provider: RuntimeProvider, config: RuntimeConfig): string {
  return provider.version?.(config) ?? config.version ?? 'current';
}

/** What import and refresh report for a declared version, given the version on PATH */
export function currentVersion(declared: string | undefined, installed: string): string {
  if (declared === undefined) {
    return installed;
  }

  // lts and latest need release lookups to check: kept, like current, while something is installed
  if (isVersionKeyword(declared) || versionMatches(declared, installed)) {
    return declared;
  }

  if (isNumericVersion(declared)) {
    const parts = declared.replace(/^v/, '').split('.').length;
    return installed.replace(/^v/, '').split('.').slice(0, parts).join('.');
  }

  return installed;
}

function isRolling(version: string): boolean {
  return version === 'latest' || version === 'lts';
}

function describeInstalled(installed: InstalledRuntime): string {
  return installed.path ? `${installed.version} (${tildify(installed.path)})` : installed.version;
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The declared resource of the provider that installs this runtime (mise-tool: the one with tool: node) */
function findDeclared(provider: RuntimeProvider, declared: ResourceJson[]): ResourceJson | undefined {
  return declared.find((d) => d.core.type === provider.type
    && Object.entries(provider.parameters ?? {}).every(([k, v]) => d.parameters[k] === v));
}

/**
 * Whether versions a config declares already cover `version`: the same wording, `current` with anything declared, or a
 * declared release that fits a range or a partial version (`22.12` covers `>=22` and `22`).
 */
export function declaredCovers(declaredVersions: string[], version: string): boolean {
  return declaredVersions.some((d) => {
    if (d === version || version === 'current') {
      return true;
    }

    if (isVersionKeyword(version) || isVersionKeyword(d) || !isNumericVersion(d)) {
      return false;
    }

    return versionMatches(version, d);
  });
}
