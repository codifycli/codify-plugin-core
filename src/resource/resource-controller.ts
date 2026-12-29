import {
  ParameterOperation,
  ResourceConfig,
  ResourceJson,
  ResourceOperation,
  StringIndexedObject,
  ValidateResponseData
} from '@codifycli/schemas';
import os from 'node:os';
import { Ajv, ValidateFunction } from 'ajv';
import cleanDeep from 'clean-deep';

import { ParameterChange } from '../plan/change-set.js';
import { Plan } from '../plan/plan.js';
import { CreatePlan, DestroyPlan, ModifyPlan } from '../plan/plan-types.js';
import { ConfigParser } from './config-parser.js';
import { ParsedParameterSetting } from './parsed-parameter-setting.js';
import { ParsedResourceSettings } from './parsed-resource-settings.js';
import { RefreshContext, Resource } from './resource.js';
import { ResourceSettings } from './resource-settings.js';
import { currentResourceOs, requiresOn } from './requires.js';
import { defaultSuggestions } from './suggestions.js';
import { VersionParameters } from './version-parameters.js';

export class ResourceController<T extends StringIndexedObject> {
  readonly resource: Resource<T>
  readonly settings: ResourceSettings<T>
  readonly parsedSettings: ParsedResourceSettings<T>

  readonly typeId: string;
  readonly dependencies: string[];
  readonly requires: string[];

  protected ajv?: Ajv;
  protected schemaValidator?: ValidateFunction;

  constructor(
    resource: Resource<T>,
  ) {
    this.resource = resource;
    this.settings = resource.getSettings();

    this.typeId = this.settings.id;
    this.dependencies = this.settings.dependencies ?? [];
    // The list of the OS the plugin runs on: the CLI adds these types (describeResources() keeps every OS)
    this.requires = requiresOn(this.settings.requires, currentResourceOs());
    this.parsedSettings = new ParsedResourceSettings<T>(this.settings);

    if (this.parsedSettings.schema) {
      this.ajv = new Ajv({
        allErrors: true,
        strict: true,
        strictRequired: false,
        allowUnionTypes: true
      })
      this.schemaValidator = this.ajv.compile(this.parsedSettings.schema);
    }
  }

  async initialize(): Promise<void> {
    return this.resource.initialize();
  }

  /** The config as the resource receives it: defaults filled in and input transformations applied (a copy) */
  async normalize(parameters: Partial<T>): Promise<Partial<T>> {
    const copy = structuredClone(parameters);
    this.addDefaultValues(copy);
    await this.applyTransformations(copy);
    return copy;
  }

  /** Whether the resource supports the OS this runs on */
  supportsThisOs(): boolean {
    const operatingSystems = this.settings.operatingSystems as string[] | undefined;
    return !operatingSystems || operatingSystems.includes(os.type());
  }

  async validate(
    core: ResourceConfig,
    parameters: Partial<T>,
  ): Promise<ValidateResponseData['resourceValidations'][0]> {
    const originalParameters = structuredClone(parameters);
    await this.applyTransformations(parameters, undefined, true);
    this.addDefaultValues(parameters);

    // Schema validation uses pre transformation parameters
    // @ts-expect-error Non esm package
    const cleanedParameters = cleanDeep(originalParameters, {
      nullValues: true,
      undefinedValues: true,
      emptyArrays: false,
      emptyStrings: false,
      emptyObjects: false,
      NaNValues: false
    });

    if (this.schemaValidator) {
      const isValid = this.schemaValidator(cleanedParameters);

      if (!isValid) {
        return {
          isValid: false,
          resourceName: core.name,
          resourceType: core.type,
          schemaValidationErrors: this.schemaValidator?.errors ?? [],
        }
      }
    }

    // Zod refinements (.refine / .superRefine) can't be expressed in JSON schema, so they are only checked here
    if (this.parsedSettings.zodSchema) {
      const result = this.parsedSettings.zodSchema.safeParse(cleanedParameters);
      if (!result.success) {
        return {
          customValidationErrorMessage: result.error.issues
            .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
            .join('\n'),
          isValid: false,
          resourceName: core.name,
          resourceType: core.type,
          schemaValidationErrors: [],
        }
      }
    }

    // Keywords and ranges the version parameters don't accept
    const versionErrors = this.versionParameters().validate(originalParameters);
    if (versionErrors.length > 0) {
      return {
        customValidationErrorMessage: versionErrors.join('\n'),
        isValid: false,
        resourceName: core.name,
        resourceType: core.type,
        schemaValidationErrors: [],
      }
    }

    let isValid = true;
    let customValidationErrorMessage;
    try {
      await this.resource.validate(parameters);
    } catch (error) {
      isValid = false;
      customValidationErrorMessage = (error as Error).message;
    }

    if (!isValid) {
      return {
        customValidationErrorMessage,
        isValid: false,
        resourceName: core.name,
        resourceType: core.type,
        schemaValidationErrors: this.schemaValidator?.errors ?? [],
      }
    }

    return {
      isValid: true,
      resourceName: core.name,
      resourceType: core.type,
      schemaValidationErrors: [],
    }
  }

  /**
   * Values to suggest for `parameter` while the user writes it: the resource's own `suggest`, else the defaults for
   * its type (paths, versions). Never throws: a failing suggestion is just no suggestion.
   */
  async suggest(parameter: string, query: string, parameters: Record<string, unknown> = {}): Promise<string[]> {
    const settings = this.parsedSettings.parameterSettings as Record<string, ParsedParameterSetting>;
    const setting = settings[parameter];
    if (!setting) {
      return [];
    }

    try {
      const values = setting.suggest
        ? await setting.suggest(query, parameters)
        : await defaultSuggestions(parameter, setting, query, parameters, settings);
      return [...new Set(values.filter((v) => typeof v === 'string' && v.length > 0))];
    } catch {
      return [];
    }
  }

  async match(resource: ResourceJson, array: Array<ResourceJson>): Promise<ResourceJson | undefined> {
    if (resource.core.type !== this.typeId) {
      throw new Error(`Unknown type passed into match method: ${resource.core.type} for ${this.typeId}`);
    }

    if (!this.parsedSettings.allowMultiple) {
      return array.find((r) => r.core.type === resource.core.type)
    }


    const { name, type } = resource.core;
    const parameterMatcher = this.parsedSettings.matcher;

    for (const resourceToMatch of array) {
      if (type !== resourceToMatch.core.type) {
        return undefined;
      }

      // If the user specifies the same name for the resource and it's not auto-generated (a number) then it's the same resource
      if (name === resourceToMatch.core.name
        && name
        && Number.isInteger(Number.parseInt(name, 10))
      ) {
        return resourceToMatch;
      }

      const originalParams = structuredClone(resource.parameters) as Partial<T>;
      const paramsToMatch = structuredClone(resourceToMatch.parameters) as Partial<T>;

      this.addDefaultValues(originalParams);
      await this.applyTransformations(originalParams);

      this.addDefaultValues(paramsToMatch);
      await this.applyTransformations(paramsToMatch);

      const match = parameterMatcher(originalParams, paramsToMatch);
      if (match) {
        return resourceToMatch;
      }
    }
  }

  async plan(
    core: ResourceConfig,
    desired: Partial<T> | null,
    state: Partial<T> | null,
    isStateful = false,
    commandType = 'plan',
  ): Promise<Plan<T>> {
    this.validatePlanInputs(core, desired, state, isStateful);
    const context: RefreshContext<T> = {
      commandType: commandType as 'plan' | 'validationPlan',
      isStateful,
      originalDesiredConfig: structuredClone(desired),
    };

    this.addDefaultValues(desired);
    await this.applyTransformations(desired);

    this.addDefaultValues(state);
    await this.applyTransformations(state);

    // Parse data from the user supplied config
    const parsedConfig = new ConfigParser(desired, state, this.parsedSettings.statefulParameters)
    const {
      allParameters,
      allNonStatefulParameters,
      allStatefulParameters,
    } = parsedConfig;

    // Lookups the config is sure to need (latest / lts) start now and run while the resource is refreshed
    const versions = this.versionParameters();
    versions.prefetch(desired, allParameters);

    // Refresh resource parameters. This refreshes the parameters that configure the resource itself
    const currentArray = await this.refreshNonStatefulParameters(allNonStatefulParameters, context);

    // Short circuit here. If the resource is non-existent, there's no point checking stateful parameters
    if (currentArray === null
      || currentArray === undefined
      || currentArray.length === 0
      || currentArray.filter(Boolean).length === 0
    ) {
      // Nothing is installed: the versions to install are resolved now, so the plan shows them
      await versions.resolve(desired, null, allParameters);
      return Plan.calculate({
        desired,
        currentArray,
        state,
        core,
        settings: this.parsedSettings,
        isStateful,
      });
    }

    // Refresh stateful parameters. These parameters have state external to the resource. Each variation of the
    // current parameters (each array element) is passed into the stateful parameter refresh.
    const statefulCurrentParameters = await this.refreshStatefulParameters(allStatefulParameters, currentArray, allParameters);
    const mergedCurrentArray = currentArray.map((c, idx) => ({ ...c, ...statefulCurrentParameters[idx] }));

    // Report installed versions with the config's wording where they fit it, then resolve what nothing fits
    for (const current of mergedCurrentArray) {
      await versions.label(current, desired, allParameters);
    }

    await versions.resolve(desired, mergedCurrentArray, allParameters);

    return Plan.calculate({
      desired,
      currentArray: mergedCurrentArray,
      state,
      core,
      settings: this.parsedSettings,
      isStateful
    })
  }

  async planDestroy(
    core: ResourceConfig,
    parameters: Partial<T>
  ): Promise<Plan<T>> {
    this.addDefaultValues(parameters);
    await this.applyTransformations(parameters);

    // Use refresh parameters if specified, otherwise try to refresh as many parameters as possible here
    const parametersToRefresh = this.settings.refreshInput?.keys
      ? {
        ...Object.fromEntries(
          this.settings.refreshInput.keys.map((k) => [k, null])
        ),
        ...this.settings.refreshInput?.defaultValues,
        ...parameters,
      }
      : {
        ...Object.fromEntries(
          this.getAllParameterKeys().map((k) => [k, null])
        ),
        ...this.settings.refreshInput?.defaultValues,
        ...parameters,
      };

    return this.plan(core, null, parametersToRefresh, true);
  }

  async apply(plan: Plan<T>): Promise<void> {
    if (plan.getResourceType() !== this.typeId) {
      throw new Error(`Internal error: Plan set to wrong resource during apply. Expected ${this.typeId} but got: ${plan.getResourceType()}`);
    }

    switch (plan.changeSet.operation) {
      case ResourceOperation.CREATE: {
        return this.applyCreate(plan);
      }

      case ResourceOperation.MODIFY: {
        return this.applyModify(plan);
      }

      case ResourceOperation.RECREATE: {
        await this.applyDestroy(plan);
        return this.applyCreate(plan);
      }

      case ResourceOperation.DESTROY: {
        return this.applyDestroy(plan);
      }
    }
  }

  async import(
    core: ResourceConfig,
    parameters: Partial<T>,
    autoSearchAll = false,
  ): Promise<Array<ResourceJson> | null> {
    if (this.settings.import?.disabled) {
      throw new Error(`Type: ${this.typeId} cannot be imported`);
    }

    // Auto search means that no required parameters will be provided. We will try to generate it ourselves or return an
    // empty array if they can't be.
    if (autoSearchAll && this.settings.allowMultiple) {
      return this.findInstances(core);
    }

    return this.refreshForImport(core, parameters);
  }

  /**
   * Find every instance of this resource that currently exists on the system using
   * {@link ResourceSettings.allowMultiple.findAllParameters}. Each instance is refreshed so only instances that
   * actually exist are returned.
   *
   * Unlike {@link import}, this is discovery only and is not blocked by `import.disabled` (ex: destroy
   * uses it to let the user pick which instance to remove). Returns an empty array if the resource doesn't support
   * multiple instances or can't discover them.
   *
   * @param core The core config (type, name) to attach to each instance found
   * @returns Every instance found on the system
   */
  async findInstances(core: ResourceConfig): Promise<Array<ResourceJson>> {
    const { allowMultiple } = this.settings;
    if (!allowMultiple || allowMultiple === true || !allowMultiple.findAllParameters) {
      return [];
    }

    const parametersToFind = await allowMultiple.findAllParameters();
    const results = await Promise.all(parametersToFind.map((p) =>
      this.refreshForImport(core, p).catch(() => null))
    );

    return results.filter(Boolean).flat() as ResourceJson[];
  }

  private async refreshForImport(
    core: ResourceConfig,
    parameters: Partial<T>,
  ): Promise<Array<ResourceJson>> {
    const context: RefreshContext<T> = {
      commandType: 'import',
      isStateful: true,
      originalDesiredConfig: structuredClone(parameters),
    };

    this.addDefaultValues(parameters);
    await this.applyTransformations(parameters);

    // Use refresh parameters if specified, otherwise try to refresh as many parameters as possible here
    const parametersToRefresh = this.getParametersToRefreshForImport(parameters, context);

    // Parse data from the user supplied config
    const parsedConfig = new ConfigParser(parametersToRefresh, null, this.parsedSettings.statefulParameters)
    const {
      allParameters,
      allNonStatefulParameters,
      allStatefulParameters,
    } = parsedConfig;

    const currentParametersArray = await this.refreshNonStatefulParameters(allNonStatefulParameters, context);

    if (currentParametersArray === null
      || currentParametersArray === undefined
      || currentParametersArray.filter(Boolean).length === 0
    ) {
      return [];
    }

    const statefulCurrentParameters = await this.refreshStatefulParameters(allStatefulParameters, currentParametersArray, allParameters);
    const resultParametersArray = currentParametersArray
      ?.map((r, idx) => ({ ...r, ...statefulCurrentParameters[idx] }))

    // Same labelling as plan, against what the config says (not the refresh defaults): a range or keyword the system
    // fits is kept, otherwise the installed version is written. An import without a config gets concrete versions.
    const versions = this.versionParameters();
    for (const result of resultParametersArray) {
      await versions.label(result, context.originalDesiredConfig, allParameters);
    }

    for (const result of resultParametersArray) {
      await this.applyTransformations(result, { original: context.originalDesiredConfig });
      this.removeDefaultValues(result, parameters);
    }

    // The result becomes the user's config: null isn't a valid value for most schemas, a parameter that isn't set is left out
    return resultParametersArray.map((r) => ({
      core,
      parameters: Object.fromEntries(Object.entries(r).filter(([, value]) => value !== null)),
    }))
  }

  private async applyCreate(plan: Plan<T>): Promise<void> {
    const versions = this.versionParameters();
    await this.resolveVersionsForApply(versions, plan, plan.changeSet.parameterChanges
      .filter((pc) => !this.parsedSettings.statefulParameters.has(pc.name)));
    await this.resource.create(plan as CreatePlan<T>);

    const statefulParameterChanges = this.getSortedStatefulParameterChanges(plan.changeSet.parameterChanges)

    for (const parameterChange of statefulParameterChanges) {
      const statefulParameter = this.parsedSettings.statefulParameters.get(parameterChange.name)!;
      // Resolved now: the tool listing the releases may have been installed by create() above
      await this.resolveVersionsForApply(versions, plan, [parameterChange]);
      await statefulParameter.add(parameterChange.newValue, plan);
    }
  }

  /**
   * Resolves the version values of `changes` (in place, in the change and in the plan's desired config) that the plan
   * couldn't, right before they are applied. See VersionParameters.resolveForApply.
   */
  private async resolveVersionsForApply(versions: VersionParameters, plan: Plan<T>, changes: Array<ParameterChange<T>>): Promise<void> {
    const desired = (plan.desiredConfig ?? {}) as Record<string, unknown>;
    for (const change of changes) {
      if (change.operation === ParameterOperation.REMOVE || change.operation === ParameterOperation.NOOP) {
        continue;
      }

      const resolved = await versions.resolveForApply(change.name as string, change.newValue, change.previousValue, desired);
      if (resolved !== change.newValue) {
        change.newValue = resolved;
        desired[change.name as string] = resolved;
      }
    }
  }

  private versionParameters(): VersionParameters {
    const { allowMultiple } = this.settings;
    const identifying = typeof allowMultiple === 'object' ? allowMultiple.identifyingParameters ?? [] : [];
    return new VersionParameters(this.typeId, this.parsedSettings.parameterSettings, identifying);
  }

  private async applyModify(plan: Plan<T>): Promise<void> {
    const parameterChanges = plan
      .changeSet
      .parameterChanges
      .filter((c: ParameterChange<T>) => c.operation !== ParameterOperation.NOOP);

    const statelessParameterChanges = parameterChanges
      .filter((pc: ParameterChange<T>) => !this.parsedSettings.statefulParameters.has(pc.name))

    const versions = this.versionParameters();
    for (const pc of statelessParameterChanges) {
      await this.resolveVersionsForApply(versions, plan, [pc]);
      await this.resource.modify(pc, plan as ModifyPlan<T>);
    }

    const statefulParameterChanges = this.getSortedStatefulParameterChanges(plan.changeSet.parameterChanges)

    for (const parameterChange of statefulParameterChanges) {
      const statefulParameter = this.parsedSettings.statefulParameters.get(parameterChange.name)!;
      await this.resolveVersionsForApply(versions, plan, [parameterChange]);

      switch (parameterChange.operation) {
        case ParameterOperation.ADD: {
          await statefulParameter.add(parameterChange.newValue, plan);
          break;
        }

        case ParameterOperation.MODIFY: {
          await statefulParameter.modify(parameterChange.newValue, parameterChange.previousValue, plan);
          break;
        }

        case ParameterOperation.REMOVE: {
          await statefulParameter.remove(parameterChange.previousValue, plan);
          break;
        }
      }
    }
  }

  private async applyDestroy(plan: Plan<T>): Promise<void> {
    // If this option is set (defaults to false), then stateful parameters need to be destroyed
    // as well. This means that the stateful parameter wouldn't have been normally destroyed with applyDestroy()
    if (this.parsedSettings.removeStatefulParametersFirst) {
      const statefulParameterChanges = this.getSortedStatefulParameterChanges(plan.changeSet.parameterChanges)

      for (const parameterChange of statefulParameterChanges) {
        const statefulParameter = this.parsedSettings.statefulParameters.get(parameterChange.name)!;
        await statefulParameter.remove(parameterChange.previousValue, plan);
      }
    }

    await this.resource.destroy(plan as DestroyPlan<T>);
  }

  private validateRefreshResults(refresh: Array<Partial<T>> | null) {
    if (!refresh) {
      return;
    }

    if (!this.settings.allowMultiple && refresh.length > 1) {
      throw new Error(`Resource: ${this.settings.id}. Allow multiple was set to false but multiple refresh results were returned.

${JSON.stringify(refresh, null, 2)}     
`)
    }
  }

  private async applyTransformations(config: Partial<T> | null, reverse?: {
    original: Partial<T> | null
  }, skipConfigTransformation = false): Promise<void> {
    if (!config) {
      return;
    }

    for (const [key, inputTransformation] of Object.entries(this.parsedSettings.inputTransformations)) {
      if (config[key] === undefined || !inputTransformation) {
        continue;
      }

      // Not set on the system: a path or string would be written as the text "null"
      if (reverse && config[key] === null) {
        continue;
      }

      (config as Record<string, unknown>)[key] = reverse
        ? await inputTransformation.from(config[key], reverse.original?.[key])
        : await inputTransformation.to(config[key]);
    }

    if (this.settings.transformation && !skipConfigTransformation) {
      const transformed = reverse
        ? await this.settings.transformation.from({ ...config }, reverse.original)
        : await this.settings.transformation.to({ ...config })

      Object.keys(config).forEach((k) => delete config[k])
      Object.assign(config, transformed);
    }
  }

  private addDefaultValues(config: Partial<T> | null): void {
    if (!config) {
      return;
    }

    for (const [key, defaultValue] of Object.entries(this.parsedSettings.defaultValues)) {
      if (defaultValue !== undefined && (config[key] === undefined || config[key] === null)) {
        (config as Record<string, unknown>)[key] = defaultValue;
      }
    }
  }

  private removeDefaultValues(newConfig: Partial<T> | null, originalConfig: Partial<T>): void {
    if (!newConfig) {
      return;
    }

    for (const [key, defaultValue] of Object.entries(this.parsedSettings.defaultValues)) {
      if (defaultValue !== undefined && (newConfig[key] === defaultValue || originalConfig[key] === undefined || originalConfig[key] === null)) {
        delete newConfig[key];
      }
    }

  }

  private async refreshNonStatefulParameters(resourceParameters: Partial<T>, context: RefreshContext<T>): Promise<Array<Partial<T>> | null> {
    const result = await this.resource.refresh(resourceParameters, context);

    const currentParametersArray = Array.isArray(result) || result === null
      ? result
      : [result]

    this.validateRefreshResults(currentParametersArray);
    return currentParametersArray;
  }

  // Refresh stateful parameters
  // This refreshes parameters that are stateful (they can be added, deleted separately from the resource)
  private async refreshStatefulParameters(
    statefulParametersConfig: Partial<T>,
    currentArray: Array<Partial<T>>,
    allParameters: Partial<T>
  ): Promise<Array<Partial<T>>> {
    const result: Array<Partial<T>> = Array.from({ length: currentArray.length }, () => ({}))
    const sortedEntries = Object.entries(statefulParametersConfig)
      .sort(
        ([key1], [key2]) => this.parsedSettings.statefulParameterOrder.get(key1)! - this.parsedSettings.statefulParameterOrder.get(key2)!
      )

    for (const [idx, refreshedParams] of currentArray.entries()) {
      await Promise.all(sortedEntries.map(async ([key, desiredValue]) => {
        const statefulParameter = this.parsedSettings.statefulParameters.get(key);
        if (!statefulParameter) {
          throw new Error(`Stateful parameter ${key} was not found`);
        }

        (result[idx][key] as T[keyof T] | null) = await statefulParameter.refresh(desiredValue ?? null, { ...allParameters, ...refreshedParams })
      }))
    }

    return result;
  }

  private validatePlanInputs(
    core: ResourceConfig,
    desired: Partial<T> | null,
    current: Partial<T> | null,
    isStateful: boolean,
  ) {
    if (!core || !core.type) {
      throw new Error('Core parameters type must be defined');
    }

    if (!desired && !current) {
      throw new Error('Desired config and current config cannot both be missing')
    }

    if (!isStateful && !desired) {
      throw new Error('Desired config must be provided in non-stateful mode')
    }
  }

  private getSortedStatefulParameterChanges(parameterChanges: ParameterChange<T>[]) {
    return parameterChanges
      .filter((pc: ParameterChange<T>) => this.parsedSettings.statefulParameters.has(pc.name))
      .sort((a, b) =>
        this.parsedSettings.statefulParameterOrder.get(a.name)! - this.parsedSettings.statefulParameterOrder.get(b.name)!
      )
  }

  private getAllParameterKeys(): string[] {
    return this.parsedSettings.schema
      ? Object.keys((this.parsedSettings.schema as any)?.properties)
      : Object.keys(this.parsedSettings.parameterSettings);
  }

  private getParametersToRefreshForImport(parameters: Partial<T>, context: RefreshContext<T>): Partial<T> {
    if (this.settings.refreshInput?.map) {
      return this.settings.refreshInput.map(parameters, context);
    }

    return this.settings.refreshInput?.keys
      ? {
        ...Object.fromEntries(
          this.settings.refreshInput.keys.map((k) => [k, null])
        ),
        ...this.settings.refreshInput?.defaultValues,
        ...parameters,
        ...(Object.fromEntries( // If a default value was used, but it was also declared in refreshInput.defaultValues, prefer that value instead
          Object.entries(parameters).filter(([k, v]) =>
            this.parsedSettings.defaultValues[k] !== undefined
            && v === this.parsedSettings.defaultValues[k]
            && context.originalDesiredConfig?.[k] === undefined
            && this.settings.refreshInput?.defaultValues?.[k] !== undefined
          ).map(([k]) => [k, this.settings.refreshInput!.defaultValues![k]])
        ))
      }
      : {
        ...Object.fromEntries(
          this.getAllParameterKeys().map((k) => [k, null])
        ),
        ...this.settings.refreshInput?.defaultValues,
        ...parameters,
      };
  }
}

