import {
  ApplyRequestData,
  ParameterOperation,
  PlanResponseData,
  ResourceConfig,
  ResourceOperation,
  StringIndexedObject,
} from '@codifycli/schemas';
import { v4 as uuidV4 } from 'uuid';

import { ParsedResourceSettings } from '../resource/parsed-resource-settings.js';
import { ChangeSet } from './change-set.js';

/**
 * A plan represents a set of actions that after taken will turn the current resource into the desired one.
 * A plan consists of list of parameter level changes (ADD, REMOVE, MODIFY or NO-OP) as well as a resource level
 * operation (CREATE, DESTROY, MODIFY, RE-CREATE, NO-OP).
 */
export class Plan<T extends StringIndexedObject> {
  id: string;

  /**
   * List of changes to make
   */
  changeSet: ChangeSet<T>;

  /**
   * Ex: name, type, dependsOn etc. Metadata parameters
   */
  coreParameters: ResourceConfig;

  isStateful: boolean;

  constructor(id: string, changeSet: ChangeSet<T>, coreParameters: ResourceConfig, isStateful: boolean) {
    this.id = id;
    this.changeSet = changeSet;
    this.coreParameters = coreParameters;
    this.isStateful = isStateful;
  }

  /**
   * The desired config that a plan will achieve after executing all the actions.
   */
  get desiredConfig(): T | null {
    if (this.changeSet.operation === ResourceOperation.DESTROY) {
      return null;
    }

    return this.changeSet.desiredParameters;
  }

  /**
   * The current config that the plan is changing.
   */
  get currentConfig(): T | null {
    if (this.changeSet.operation === ResourceOperation.CREATE) {
      return null;
    }

    return this.changeSet.currentParameters;
  }

  get resourceId(): string {
    return this.coreParameters.name
      ? `${this.coreParameters.type}.${this.coreParameters.name}`
      : this.coreParameters.type;
  }

  static calculate<T extends StringIndexedObject>(params: {
    desired: Partial<T> | null,
    currentArray: Partial<T>[] | null,
    state: Partial<T> | null,
    core: ResourceConfig,
    settings: ParsedResourceSettings<T>,
    isStateful: boolean,
  }): Plan<T> {
    const {
      desired,
      currentArray,
      state,
      core,
      settings,
      isStateful
    } = params

    const current = Plan.matchCurrentParameters<T>({
      desired,
      currentArray,
      state,
      settings,
      isStateful
    });

    let filteredCurrentParameters = Plan.filterCurrentParams<T>({
      desired,
      current,
      state,
      settings,
      isStateful
    });

    const nonStatefulEntries = filteredCurrentParameters
      ? Object.entries(filteredCurrentParameters).filter(([k]) => !settings.statefulParameters.has(k))
      : [];
    if (filteredCurrentParameters && nonStatefulEntries.length > 0 && nonStatefulEntries.every(([, v]) => ChangeSet.isAbsent(v))) {
      filteredCurrentParameters = null;
    }

    // Empty
    if (!filteredCurrentParameters && !desired) {
      return new Plan(
        uuidV4(),
        ChangeSet.empty<T>(),
        core,
        isStateful,
      )
    }

    // CREATE
    if (!filteredCurrentParameters && desired) {
      return new Plan(
        uuidV4(),
        ChangeSet.create(desired, settings),
        core,
        isStateful,
      )
    }

    // DESTROY
    if (filteredCurrentParameters && !desired) {
      // We can manually override destroys. If a resource cannot be destroyed (for instance the npm resource relies on NodeJS being created and destroyed)
      if (!settings.canDestroy) {
        // Package managers that can't be removed themselves (apt, npm): destroying them removes their items instead
        if (settings.destroyItemsOnly) {
          const withoutItems = {
            ...filteredCurrentParameters,
            ...Object.fromEntries(settings.destroyItemParameters
              .filter((p) => filteredCurrentParameters![p] !== undefined)
              .map((p) => [p, []])),
          } as Partial<T>;

          return new Plan(
            uuidV4(),
            ChangeSet.calculateModification(withoutItems, filteredCurrentParameters, settings.parameterSettings),
            core,
            isStateful,
          )
        }

        return new Plan(
          uuidV4(),
          ChangeSet.noop(filteredCurrentParameters, settings),
          core,
          isStateful,
        )
      }

      return new Plan(
        uuidV4(),
        ChangeSet.destroy(filteredCurrentParameters, settings),
        core,
        isStateful,
      )
    }

    // NO-OP, MODIFY or RE-CREATE
    const changeSet = ChangeSet.calculateModification(
      desired!,
      filteredCurrentParameters!,
      settings.parameterSettings,
    );

    return new Plan(
      uuidV4(),
      changeSet,
      core,
      isStateful,
    );
  }

  //   2. Even if there was (maybe for testing reasons), the plan values should not be adjusted
  static fromResponse<T extends ResourceConfig>(data: ApplyRequestData['plan'], defaultValues?: Partial<Record<keyof T, unknown>>): Plan<T> {
    if (!data) {
      throw new Error('Data is empty');
    }

    addDefaultValues();

    return new Plan(
      uuidV4(),
      new ChangeSet<T>(
        data.operation,
        data.parameters.map((p) => ({
          ...p,
          isSensitive: p.isSensitive ?? false,
        })),
      ),
      {
        type: data.resourceType,
        name: data.resourceName,
      },
      data.isStateful
    );

   function addDefaultValues(): void {
      Object.entries(defaultValues ?? {})
        .forEach(([key, defaultValue]) => {
          const configValueExists = data!
            .parameters
            .some((p) => p.name === key);

          // Only set default values if the value does not exist in the config
          if (configValueExists) {
            return;
          }

          switch (data!.operation) {
            case ResourceOperation.CREATE: {
              data!.parameters.push({
                name: key,
                operation: ParameterOperation.ADD,
                previousValue: null,
                newValue: defaultValue,
              });
              break;
            }

            case ResourceOperation.DESTROY: {
              data!.parameters.push({
                name: key,
                operation: ParameterOperation.REMOVE,
                previousValue: defaultValue,
                newValue: null,
              });
              break;
            }

            case ResourceOperation.MODIFY:
            case ResourceOperation.RECREATE:
            case ResourceOperation.NOOP: {
              data!.parameters.push({
                name: key,
                operation: ParameterOperation.NOOP,
                previousValue: defaultValue,
                newValue: defaultValue,
              });
              break;
            }
          }
        });
    }

  }

  /**
   * The type (id) of the resource
   *
   * @return string
   */
  getResourceType(): string {
    return this.coreParameters.type
  }

  /**
   * When multiples of the same resource are allowed, this matching function will match a given config with one of the
   * existing configs on the system. For example if there are multiple versions of Android Studios installed, we can use
   * the application name and location to match it to our desired configs name and location.
   *
   * @param params
   * @private
   */
  private static matchCurrentParameters<T extends StringIndexedObject>(params: {
    desired: Partial<T> | null,
    currentArray: Partial<T>[] | null,
    state: Partial<T> | null,
    settings: ParsedResourceSettings<T>,
    isStateful: boolean,
  }): Partial<T> | null {
    const {
      desired,
      currentArray,
      state,
      settings,
      isStateful
    } = params;

    if (!settings.allowMultiple) {
      return currentArray?.[0] ?? null;
    }

    if (!currentArray) {
      return null;
    }

    const { matcher: parameterMatcher, id } = settings;
    const matcher = (desired: Partial<T>, currentArray: Partial<T>[]): Partial<T> | undefined => {
      const matched = currentArray.filter((c) => parameterMatcher(desired, c))
      if (matched.length > 1) {
        console.warn(`Resource: ${id} did not uniquely match resources when allow multiple is set to true`)
      }

      return matched[0];
    }

    if (isStateful) {
      return state
        ? matcher(state, currentArray) ?? null
        : null
    }

    return matcher(desired!, currentArray) ?? null;
  }

  /**
   *  Only keep relevant params for the plan. We don't want to change settings that were not already
   *  defined.
   *
   *  1. In stateless mode, filter current by desired. We only want to know about settings that the user has specified
   *  2. In stateful mode, filter current by state and desired. We only know about the settings the user has previously set
   *  or wants to set. If a parameter is not specified then it's not managed by Codify.
   */
  private static filterCurrentParams<T extends StringIndexedObject>(params: {
    desired: Partial<T> | null,
    current: Partial<T> | null,
    state: Partial<T> | null,
    settings: ParsedResourceSettings<T>,
    isStateful: boolean,
  }): Partial<T> | null {
    const {
      desired,
      current,
      state,
      settings,
      isStateful
    } = params;

    if (!current) {
      return null;
    }

    const filteredCurrent = filterCurrent()
    if (!filteredCurrent) {
      return null
    }

    // Filter array elements and object keys too: only the ones in the config are managed. In stateless mode filter by
    // desired. In stateful mode filter by state + desired: an element in the state but not in desired is planned as a
    // removal, while elements in neither (ex: the other formulae installed with homebrew) are left alone.
    const filterBy = isStateful ? mergeFilterValues(state, desired) : desired;
    const filteredValues = Object.fromEntries(
      Object.entries(filteredCurrent)
        .map(([k, v]) => [k, v, settings.parameterSettings[k]?.filterInStatelessMode] as const)
        .filter(([k, v, filter]) => filter && isSameShape(filterBy?.[k], v))
        .map(([k, v, filter]) => [k, filter!(filterBy![k], v)])
    )

    return { ...filteredCurrent, ...filteredValues }

    function mergeFilterValues(a: Partial<T> | null, b: Partial<T> | null): Partial<T> | null {
      if (!a || !b) {
        return a ?? b;
      }

      const result: Record<string, unknown> = { ...a };
      for (const [k, v] of Object.entries(b)) {
        const existing = result[k];
        if (Array.isArray(existing) && Array.isArray(v)) {
          result[k] = [...existing, ...v];
        } else if (isSameShape(existing, v) && !Array.isArray(existing) && !Array.isArray(v)) {
          result[k] = { ...(existing as object), ...(v as object) };
        } else {
          result[k] = v ?? existing;
        }
      }

      return result as Partial<T>;
    }

    function isSameShape(a: unknown, b: unknown): boolean {
      if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b);
      }

      return a !== null && b !== null && typeof a === 'object' && typeof b === 'object';
    }

    function filterCurrent(): Partial<T> | null {
      if (!current) {
        return null;
      }

      if (isStateful) {
        const keys = new Set([...Object.keys(state ?? {}), ...Object.keys(desired ?? {})]);
        return Object.fromEntries(
          Object.entries(current)
            .filter(([k]) => keys.has(k))
        ) as Partial<T>;
      }

      // Stateless mode
      const keys = new Set(Object.keys(desired ?? {}));
      return Object.fromEntries(
        Object.entries(current)
          .filter(([k]) => keys.has(k))
      ) as Partial<T>;
    }
  }

  // TODO: This needs to be revisited. I don't think this is valid anymore.
  //   1. For all scenarios, there shouldn't be an apply without a plan beforehand

  requiresChanges(): boolean {
    return this.changeSet.operation !== ResourceOperation.NOOP;
  }

  /** Convert the plan to a JSON response object */
  toResponse(): PlanResponseData {
    return {
      planId: this.id,
      operation: this.changeSet.operation,
      isStateful: this.isStateful,
      resourceName: this.coreParameters.name,
      resourceType: this.coreParameters.type,
      parameters: this.changeSet.parameterChanges,
    }
  }
}
