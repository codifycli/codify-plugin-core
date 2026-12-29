import {
  ApplyRequestData,
  FindInstancesRequestData,
  FindInstancesResponseData,
  GetResourceInfoRequestData,
  GetResourceInfoResponseData,
  ImportRequestData,
  ImportResponseData,
  InitializeRequestData,
  InitializeResponseData,
  MatchRequestData,
  MatchResponseData,
  PlanRequestData,
  PlanResponseData,
  ResourceConfig,
  ResourceJson,
  SetVerbosityRequestData,
  ValidateRequestData,
  ValidateResponseData,
  SuggestRequestData,
  SuggestResponseData,
  ResolveRequestData,
  ResolveResponseData,
  ResourceOperation,
} from '@codifycli/schemas';

import { ApplyValidationError } from '../common/errors.js';
import { Plan } from '../plan/plan.js';
import { BackgroundPty } from '../pty/background-pty.js';
import { getPty } from '../pty/index.js';
import { RebootRequests } from '../messages/reboot-request.js';
import { SequentialPty } from '../pty/seqeuntial-pty.js';
import { Resource } from '../resource/resource.js';
import { ResourceController } from '../resource/resource-controller.js';
import { ProviderAccess, VirtualResource } from '../resource/virtual-resource.js';
import { ptyLocalStorage } from '../utils/pty-local-storage.js';
import { VerbosityLevel } from '../utils/verbosity-level.js';
import { IGNORES_SHELL_STARTUP_OUTPUT } from '../pty/startup-output.js';
import { resourceDefinition, resourceInfo } from './describe.js';

export class Plugin {
  planStorage: Map<string, Plan<any>>;
  planPty = new BackgroundPty();
  minSupportedCliVersion: string | undefined;

  constructor(
    public name: string,
    public resourceControllers: Map<string, ResourceController<ResourceConfig>>,
    options?: { minSupportedCliVersion?: string }
  ) {
    this.planStorage = new Map();
    this.minSupportedCliVersion = options?.minSupportedCliVersion;
  }

  static create(
    name: string,
    resources: Resource<any>[],
    options?: { minSupportedCliVersion?: string }
  ) {
    const controllers = resources
      .map((resource) => new ResourceController(resource))

    const controllersMap = new Map<string, ResourceController<any>>(
      controllers.map((r) => [r.typeId, r] as const)
    );

    for (const controller of controllers) {
      const supersededBy = controller.settings.import?.supersededBy;
      if (supersededBy !== undefined && (supersededBy === controller.typeId || !controllersMap.has(supersededBy))) {
        throw new Error(`Resource: ${controller.typeId}. import.supersededBy must be the type of another resource in this plugin. Received: ${supersededBy}`);
      }
    }

    for (const controller of controllers) {
      if (!(controller.resource instanceof VirtualResource)) {
        continue;
      }

      for (const type of controller.resource.providerTypes()) {
        const provider = controllersMap.get(type);
        if (!provider || provider.resource instanceof VirtualResource) {
          throw new Error(`Resource: ${controller.typeId}. Its providers must be resources of this plugin that aren't virtual. Received: ${type}`);
        }
      }
    }

    return new Plugin(name, controllersMap, options);
  }

  async initialize(data: InitializeRequestData): Promise<InitializeResponseData & { [IGNORES_SHELL_STARTUP_OUTPUT]: boolean }> {
    if (data.verbosityLevel) {
      VerbosityLevel.set(data.verbosityLevel);
    }

    for (const controller of this.resourceControllers.values()) {
      await controller.initialize();
    }

    return {
      minSupportedCliVersion: this.minSupportedCliVersion,
      // Not in @codifycli/schemas yet (the response allows extra fields). Tells the CLI that the shell's startup output
      // (a greeting printed by an rc file) can't get into the output of this plugin's commands, so its shell check only
      // has to fail when the shell waits for input.
      [IGNORES_SHELL_STARTUP_OUTPUT]: true,
      resourceDefinitions: [...this.resourceControllers.values()].map((r) => resourceDefinition(r)),
    }
  }

  getResourceInfo(data: GetResourceInfoRequestData): GetResourceInfoResponseData {
    const resource = this.resourceControllers.get(data.type);
    if (!resource) {
      throw new Error(`Cannot get info for resource ${data.type}, resource doesn't exist`);
    }

    return resourceInfo(resource, this.name);
  }

  async match(data: MatchRequestData): Promise<MatchResponseData> {
    const { resource: resourceConfig, array } = data;

    const resource = this.resourceControllers.get(resourceConfig.core.type);
    if (!resource) {
      throw new Error(`Resource of type ${resourceConfig.core.type} could not be found for match`);
    }

    const match = await resource.match(resourceConfig, array);
    return { match }
  }

  async import(data: ImportRequestData): Promise<ImportResponseData> {
    const { core, parameters, autoSearchAll } = data;

    if (!this.resourceControllers.has(core.type)) {
      throw new Error(`Cannot get info for resource ${core.type}, resource doesn't exist`);
    }

    const result = await ptyLocalStorage.run(this.planPty, () =>
      this.resourceControllers
        .get(core.type!)
        ?.import(core, parameters, autoSearchAll)
    )

    return {
      request: data,
      result: result ?? [],
    }
  }

  async suggest(data: SuggestRequestData): Promise<SuggestResponseData> {
    const controller = this.resourceControllers.get(data.core.type);
    if (!controller) {
      return { suggestions: [] };
    }

    // In the background PTY, like refresh: suggestions may run the tool (nvm ls) and the shell RC is sourced there
    const suggestions = await ptyLocalStorage.run(this.planPty, () =>
      controller.suggest(data.parameter, data.query, data.parameters ?? {})
    );
    return { suggestions };
  }

  /**
   * The resources to plan in place of a virtual resource (ex: node resolves to nvm with Node 22 added). Runs in the
   * background PTY like refresh: resolving refreshes the providers. Nothing is applied.
   */
  async resolve(data: ResolveRequestData): Promise<ResolveResponseData> {
    const { type } = data.resource.core;
    const controller = this.resourceControllers.get(type);
    if (!controller || !(controller.resource instanceof VirtualResource)) {
      throw new Error(`Resource ${type} is not a virtual resource of this plugin and can't be resolved`);
    }

    const resource = controller.resource as VirtualResource<any>;
    const providers: ProviderAccess = {
      supports: (providerType) => {
        const provider = this.resourceControllers.get(providerType);
        return Boolean(provider) && !(provider!.resource instanceof VirtualResource) && provider!.supportsThisOs();
      },
      plan: async (providerType, parameters) => {
        const provider = this.resourceControllers.get(providerType);
        if (!provider || !resource.providerTypes().includes(providerType)) {
          throw new Error(`${providerType} is not a provider of ${type}`);
        }

        const plan = await provider.plan({ type: providerType }, structuredClone(parameters), null, false);
        return {
          operation: plan.changeSet.operation,
          current: plan.currentConfig as null | Record<string, unknown>,
        };
      },
      installed: async (providerType, parameters) => {
        const provider = this.resourceControllers.get(providerType);
        if (!provider || !resource.providerTypes().includes(providerType)) {
          throw new Error(`${providerType} is not a provider of ${type}`);
        }

        const results = await provider.import({ type: providerType }, structuredClone(parameters) as never);
        return results?.[0]?.parameters ?? null;
      },
    };

    const resolution = await ptyLocalStorage.run(this.planPty, async () => resource.resolve(
      await controller.normalize(structuredClone(data.resource.parameters)),
      { intent: data.intent, declared: data.declared, providers },
    ));

    return {
      satisfied: resolution.satisfied ?? [],
      resources: (resolution.resources ?? []).map((r) => ({
        core: { type: r.type, ...(r.name ? { name: r.name } : {}) },
        parameters: r.parameters,
        ...(r.reason ? { reason: r.reason } : {}),
      })),
      notes: resolution.notes ?? [],
      ...(resolution.choices ? {
        choices: resolution.choices.map((c) => ({
          resource: { core: { type: c.type, ...(c.name ? { name: c.name } : {}) }, parameters: c.parameters },
          parameter: c.parameter,
          items: c.items.map((i) => ({ value: i.value, selected: i.selected, ...(i.label ? { label: i.label } : {}) })),
        })),
      } : {}),
      ...(resolution.unmanaged ? { unmanaged: resolution.unmanaged } : {}),
    };
  }

  async findInstances(data: FindInstancesRequestData): Promise<FindInstancesResponseData> {
    const { core } = data;

    if (!this.resourceControllers.has(core.type)) {
      throw new Error(`Cannot find instances for resource ${core.type}, resource doesn't exist`);
    }

    const result = await ptyLocalStorage.run(this.planPty, () =>
      this.resourceControllers
        .get(core.type)!
        .findInstances(core)
    )

    return {
      request: data,
      result,
    }
  }

  async validate(data: ValidateRequestData): Promise<ValidateResponseData> {
    const validationResults: ValidateResponseData['resourceValidations'] = [];
    for (const config of data.configs) {
      const { core, parameters } = config;

      if (!this.resourceControllers.has(core.type)) {
        throw new Error(`Resource type not found: ${core.type}`);
      }

      const validation = await ptyLocalStorage.run(this.planPty, () =>
        this.resourceControllers
          .get(core.type)!
          .validate(core, parameters)
      );

      validationResults.push(validation);
    }

    // Validate that if allow multiple is false, then only 1 of each resource exists
    const countMap = data.configs.reduce((map, resource) => {
      if (!map.has(resource.core.type)) {
        map.set(resource.core.type, 0);
      }

      const count = map.get(resource.core.type)!;
      map.set(resource.core.type, count + 1)

      return map;
    }, new Map<string, number>())

    const invalidMultipleConfigs = [...countMap.entries()].filter(([k, v]) => {
      const controller = this.resourceControllers.get(k)!;
      return !controller.parsedSettings.allowMultiple && v > 1;
    });

    if (invalidMultipleConfigs.length > 0) {
      throw new Error(
        `Multiples of the following configs were found but only 1 is allowed. [${invalidMultipleConfigs.map(([k, v]) => `${v}x ${k}`).join(', ')}] found.`)
    }

    await this.crossValidateResources(data.configs);
    return {
      resourceValidations: validationResults
    };
  }

  async plan(data: PlanRequestData): Promise<PlanResponseData> {
    const { type } = data.core

    if (!this.resourceControllers.has(type)) {
      throw new Error(`Resource type not found: ${type}`);
    }

    const plan = await ptyLocalStorage.run(this.planPty, async () => this.resourceControllers.get(type)!.plan(
      data.core,
      data.desired ?? null,
      data.state ?? null,
      data.isStateful
    ))

    this.planStorage.set(plan.id, plan);

    return plan.toResponse();
  }

  async apply(data: ApplyRequestData): Promise<void> {
    if (!data.planId && !data.plan) {
      throw new Error('For applies either plan or planId must be supplied');
    }

    const plan = this.resolvePlan(data);

    const resource = this.resourceControllers.get(plan.getResourceType());
    if (!resource) {
      throw new Error('Malformed plan with resource that cannot be found');
    }

    RebootRequests.startApply(resource.typeId);
    try {
      await ptyLocalStorage.run(new SequentialPty(), async () => {
        await resource.apply(plan);
      });
    } finally {
      RebootRequests.finishApply();
    }

    // The resource asked for a restart: what it changed only shows after it, so it can't be validated now
    if (RebootRequests.wasRequested()) {
      return;
    }

    // Validate using desired/desired. If the apply was successful, no changes should be reported back.
    // Default back desired back to current if it is not defined (for destroys only).
    // Stateful plans (destroys, item removals) keep the previous values as the state: they say which items are managed,
    // so items removed by the apply are checked and the other installed items are ignored.
    const validationPlan = await ptyLocalStorage.run(new BackgroundPty(), async () => {
      const result = await resource.plan(
        plan.coreParameters,
        plan.desiredConfig,
        plan.isStateful ? (plan.currentConfig ?? plan.desiredConfig) : (plan.desiredConfig ?? plan.currentConfig),
        plan.isStateful,
        'validationPlan'
      );

      await getPty().kill();
      return result;
    })

    if (validationPlan.requiresChanges() && !removedEveryItem(plan, validationPlan, resource.parsedSettings.destroyItemParameters)) {
      throw new ApplyValidationError(validationPlan);
    }
  }

  async setVerbosityLevel(data: SetVerbosityRequestData): Promise<void> {
    VerbosityLevel.set(data.verbosityLevel);
  }

  async kill() {
    await this.planPty.kill();
  }

  private resolvePlan(data: ApplyRequestData): Plan<ResourceConfig> {
    const { plan: planRequest, planId } = data;

    if (planId) {
      if (!this.planStorage.has(planId)) {
        throw new Error(`Plan with id: ${planId} was not found`);
      }

      return this.planStorage.get(planId)!
    }

    if (!planRequest?.resourceType || !this.resourceControllers.has(planRequest.resourceType)) {
      throw new Error('Malformed plan. Resource type must be supplied or resource type was not found');
    }

    const resource = this.resourceControllers.get(planRequest.resourceType)!;
    return Plan.fromResponse(planRequest, resource.parsedSettings.defaultValues);
  }

  protected async crossValidateResources(resources: ResourceJson[]): Promise<void> {
  }
}

/**
 * An item removal that took away the last items (ex: the only Java version of a mise-tool) can leave a resource that
 * no longer exists: mise has no java entry left, so refresh finds nothing and a validation plan wants to create it.
 * That is the apply working: the items are gone.
 */
function removedEveryItem(applied: Plan<any>, validation: Plan<any>, itemParameters: string[]): boolean {
  if (!applied.isStateful || applied.changeSet.operation !== ResourceOperation.MODIFY
    || validation.changeSet.operation !== ResourceOperation.CREATE || itemParameters.length === 0) {
    return false;
  }

  const desired = (applied.desiredConfig ?? {}) as Record<string, unknown>;
  return itemParameters.every((p) => desired[p] === undefined || desired[p] === null || (Array.isArray(desired[p]) && desired[p].length === 0));
}
