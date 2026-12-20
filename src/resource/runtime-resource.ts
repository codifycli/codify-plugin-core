import { ResourceJson, ResourceOperation, StringIndexedObject } from '@codifycli/schemas';

import { tildify } from '../utils/functions.js';
import { isNumericVersion, isVersionKeyword, versionMatches } from '../utils/versions.js';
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
  /** Whether the provider can install this version (ex: mise-tool takes no ranges). Defaults to every version */
  accepts?: (version: string) => boolean;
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

/** Where the runtime on PATH comes from */
export interface InstalledRuntime {
  version: string;
  /** The executable's path, shown to the user */
  path?: string;
}

/**
 * A virtual resource for a language runtime (node, python, ...). It resolves to one of the version managers that can
 * install it, in this order:
 *
 * 1. Nothing, when the runtime on PATH already fits the version ({@link probe}), whatever installed it.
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

  /** What the user calls the runtime in messages (ex: Node.js). Defaults to the type */
  protected displayName(): string {
    return this.getSettings().id;
  }

  providerTypes(): string[] {
    return this.runtimeProviders().map((p) => p.type);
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
    const version = config.version ?? 'current';
    const providers = this.runtimeProviders().filter((p) => context.providers.supports(p.type));
    const onPath = await this.probe().catch(() => null);

    return context.intent === 'destroy'
      ? this.resolveDestroy(version, providers, context, onPath)
      : this.resolveApply(version, providers, context, onPath);
  }

  /** The provider's config that installs `version`. `declared`: only the versions and fixed parameters */
  protected providerConfig(provider: RuntimeProvider, version: string, declared: boolean): Record<string, unknown> {
    return {
      ...provider.parameters,
      [provider.versions]: [version],
      ...(provider.default && !declared ? { [provider.default]: 'current' } : {}),
    };
  }

  private async resolveApply(
    version: string,
    providers: RuntimeProvider[],
    context: ResolveContext,
    onPath: InstalledRuntime | null,
  ): Promise<Resolution> {
    const name = this.displayName();

    // latest and lts are rolling: only the providers know the newest release
    if (onPath && !isRolling(version) && versionMatches(version, onPath.version)) {
      return { satisfied: [{ item: this.getSettings().id, by: describeInstalled(onPath) }] };
    }

    for (const provider of providers) {
      const declared = findDeclared(provider, context.declared);
      if (!declared) {
        continue;
      }

      if (declaredCovers(asStrings(declared.parameters[provider.versions]), version)) {
        // Nothing to add: the resource is returned so what depends on the virtual resource depends on it
        return {
          resources: [{
            type: provider.type,
            name: declared.core.name,
            parameters: { ...provider.parameters },
            reason: `${version} is in your ${provider.type} config`,
          }],
        };
      }

      // It can't take this version (a range for mise-tool): the next providers may
      if (!accepts(provider, version)) {
        continue;
      }

      const notes: string[] = [];
      const declaredDefault = provider.default ? declared.parameters[provider.default] : undefined;
      if (typeof declaredDefault === 'string' && !declaredCovers([declaredDefault], version)) {
        notes.push(`${name} ${version} is added to your ${provider.type} config, which keeps ${declaredDefault} as the default.`);
      }

      return {
        resources: [{
          type: provider.type,
          name: declared.core.name,
          parameters: this.providerConfig(provider, version, true),
          reason: `${provider.type} is in your config`,
        }],
        notes,
      };
    }

    const plans = await this.planProviders(providers.filter((p) => accepts(p, version)), version, false, context.providers);

    const hasIt = plans.find(({ plan }) => plan?.operation === ResourceOperation.NOOP);
    if (hasIt) {
      const notes = onPath
        ? [`${name} ${version} is installed with ${hasIt.provider.type}, but ${this.getSettings().id} on PATH is ${describeInstalled(onPath)}.`]
        : [];
      return { satisfied: [{ item: this.getSettings().id, by: `${version} (${hasIt.provider.type})` }], notes };
    }

    const installed = plans.find(({ plan, provider }) => !provider.onlyWhenDeclared
      && plan && plan.operation !== ResourceOperation.CREATE);
    if (installed) {
      return {
        resources: [{
          type: installed.provider.type,
          parameters: this.providerConfig(installed.provider, version, false),
          reason: `${installed.provider.type} is installed`,
        }],
      };
    }

    const installable = providers.filter((p) => !p.onlyWhenDeclared && accepts(p, version));
    const fallback = installable.find((p) => p.type === this.defaultProvider()) ?? installable[0];
    if (!fallback) {
      throw new Error(`None of the resources that install ${name} (${this.providerTypes().join(', ')}) supports this system.`);
    }

    return {
      resources: [{
        type: fallback.type,
        parameters: this.providerConfig(fallback, version, false),
        reason: `${name} isn't installed. ${fallback.type} is the default`,
      }],
    };
  }

  private async resolveDestroy(
    version: string,
    providers: RuntimeProvider[],
    context: ResolveContext,
    onPath: InstalledRuntime | null,
  ): Promise<Resolution> {
    const plans = await this.planProviders(providers.filter((p) => accepts(p, version)), version, true, context.providers);
    const holding = plans.filter(({ plan, provider }) => asStrings(plan?.current?.[provider.versions]).includes(version));

    if (holding.length === 0) {
      const name = this.displayName();
      const managers = providers.map((p) => p.type).join(', ');
      return {
        satisfied: [],
        notes: onPath
          ? [`${name} ${describeInstalled(onPath)} wasn't installed with ${managers} and is left alone.`]
          : [`No ${name} ${version} installed with ${managers} was found.`],
      };
    }

    return {
      satisfied: [],
      resources: holding.map(({ provider }) => ({
        type: provider.type,
        name: findDeclared(provider, context.declared)?.core.name,
        parameters: this.providerConfig(provider, version, true),
        reason: `${version} is installed with ${provider.type}`,
      })),
    };
  }

  private async planProviders(
    providers: RuntimeProvider[],
    version: string,
    declared: boolean,
    access: ProviderAccess,
  ): Promise<Array<{ plan: null | ProviderPlan; provider: RuntimeProvider }>> {
    // A provider that can't be planned (its tool fails, a keyword it doesn't support) is left out
    return Promise.all(providers.map(async (provider) => ({
      provider,
      plan: await access.plan(provider.type, this.providerConfig(provider, version, declared)).catch(() => null),
    })));
  }
}

function accepts(provider: RuntimeProvider, version: string): boolean {
  return provider.accepts?.(version) ?? true;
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
