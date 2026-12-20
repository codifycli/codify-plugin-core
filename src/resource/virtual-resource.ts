import { ResourceJson, ResourceOperation, StringIndexedObject } from '@codifycli/schemas';

import { CreatePlan, DestroyPlan } from '../plan/plan-types.js';
import { RefreshContext, Resource } from './resource.js';

/** What a virtual resource expands into. See {@link VirtualResource.resolve}. */
export interface Resolution {
  /** What is already installed and needs nothing (ex: { item: 'node', by: '24.1.0 (~/.local/share/mise/...)' }) */
  satisfied?: Array<{ item: string; by: string }>;
  /**
   * The resources the CLI plans instead of the virtual resource. A resource that matches one the project declares is
   * merged into it, and the declared values win.
   */
  resources?: Array<{ type: string; name?: string; parameters: Record<string, unknown>; reason?: string }>;
  /** Shown as plan warnings */
  notes?: string[];
  /**
   * Destroy only: everything the resources can remove, so the user chooses (ex: every Node.js version in nvm and mise).
   * Put the selected items in `resources` too: CLIs that don't ask remove those.
   */
  choices?: Array<{
    type: string;
    name?: string;
    /** The resource without its items (ex: { tool: 'node' } for mise-tool) */
    parameters: Record<string, unknown>;
    /** The parameter that lists the items (ex: nodeVersions) */
    parameter: string;
    items: Array<{ label?: string; selected: boolean; value: string }>;
  }>;
  /** Destroy only: installs that can't be removed (ex: Node.js from apt), so the user knows they stay */
  unmanaged?: Array<{ label: string }>;
}

/** What planning a provider's config would do, without applying anything. */
export interface ProviderPlan {
  /** NOOP: the provider already has it. MODIFY: the provider is installed. CREATE: it isn't */
  operation: ResourceOperation;
  /** The provider's current values (versions reported with the config's wording when they fit), null when not installed */
  current: Record<string, unknown> | null;
}

/** Read only access to the other resources of the plugin, for {@link VirtualResource.resolve}. */
export interface ProviderAccess {
  /** Whether the plugin has the resource type and it supports this machine's OS */
  supports(type: string): boolean;
  /** Plans a config of another resource of the plugin, without applying it. Runs its refresh. */
  plan(type: string, parameters: Record<string, unknown>): Promise<ProviderPlan>;
  /**
   * What another resource of the plugin has installed, as an import reports it (concrete values, ex: every installed
   * Node version), or null when it isn't installed. `parameters` identify it (ex: { tool: 'node' } for mise-tool).
   */
  installed(type: string, parameters: Record<string, unknown>): Promise<null | Record<string, unknown>>;
}

export interface ResolveContext {
  /** apply: what to install. destroy: what holds the items the virtual resource matches, so they can be removed */
  intent: 'apply' | 'destroy';
  /** The project's resources whose type is one of {@link VirtualResource.providerTypes} */
  declared: ResourceJson[];
  providers: ProviderAccess;
}

/**
 * A resource that installs nothing itself (ex: node, java). Before planning, the CLI asks it which resources to plan
 * instead ({@link resolve}): nothing when what it stands for is already installed, else the resources of the installer
 * the user has or the default one (ex: nvm with Node 22 added). Those resources are planned, applied and shown like any
 * other, so a virtual resource only decides.
 *
 * Its schema, validation, suggestions and registry metadata work like any resource's. Import and refresh report what is
 * on the machine ({@link current}). It is never planned or applied: a CLI that doesn't know virtual resources gets an
 * error asking to update it.
 */
export abstract class VirtualResource<T extends StringIndexedObject> extends Resource<T> {
  /**
   * The types it can resolve to (ex: nvm, fnm, mise-tool). They must be resources of the same plugin. The CLI sends the
   * project's resources of these types with the resolve request.
   */
  abstract providerTypes(): string[];

  /** The resources to plan in place of this one, for `config` on this machine. Runs in the background PTY like refresh. */
  abstract resolve(config: Partial<T>, context: ResolveContext): Promise<Resolution>;

  /**
   * What the machine has, for `codify import` and `codify refresh` (ex: { version: '24.1.0' }), or null when it has
   * nothing. `config` is the declared config, to keep its wording where it still fits.
   */
  async current(_config: Partial<T>): Promise<null | Partial<T>> {
    return null;
  }

  async refresh(parameters: Partial<T>, context: RefreshContext<T>): Promise<null | Partial<T>> {
    // Only import and refresh: plans go through resolve
    if (context.commandType !== 'import') {
      throw new Error(this.updateCliMessage());
    }

    return this.current(context.originalDesiredConfig ?? parameters);
  }

  async create(_plan: CreatePlan<T>): Promise<void> {
    throw new Error(this.updateCliMessage());
  }

  async destroy(_plan: DestroyPlan<T>): Promise<void> {
    throw new Error(this.updateCliMessage());
  }

  private updateCliMessage(): string {
    return `${this.getSettings().id} is resolved to other resources before planning, which this version of Codify doesn't do. Update Codify (codify update) and try again.`;
  }
}
