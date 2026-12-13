import { LinuxDistro, OS, ResourceCategory, StringIndexedObject } from '@codifycli/schemas';
import { JSONSchemaType } from 'ajv';
import { ZodObject } from 'zod';

import { ArrayStatefulParameter, StatefulParameter } from '../stateful-parameter/stateful-parameter.js';
import { NestedConfigPath } from './parameter-paths.js';
import { ParsedResourceSettings } from './parsed-resource-settings.js';
import { RefreshContext } from './resource.js';
import { Requires } from './requires.js';

export interface ExampleConfig extends Record<string, unknown> {
  title: string;
  configs: Array<Record<string, unknown>>;
  description?: string;
}

export interface ExampleConfigs {
  example1?: ExampleConfig;
  example2?: ExampleConfig;
}

export interface InputTransformation {
  to: (input: any) => Promise<any> | any;
  from: (current: any, original: any) => Promise<any> | any;
}

/**
 * The configuration and settings for a resource.
 */
export interface ResourceSettings<T extends StringIndexedObject> {

  /**
   * The typeId of the resource.
   */
  id: string;

  /**
   * List of supported operating systems
   */
  operatingSystems: Array<OS>;

  /**
   * List of supported linux distros
   */
  linuxDistros?: Array<LinuxDistro>;

  /**
   * Schema to validate user configs with. Must be in the format JSON Schema draft07
   */
  schema?: Partial<JSONSchemaType<T | any>> | ZodObject;

  /**
   * Mark the resource as sensitive. Defaults to false. This prevents the resource from automatically being imported by init and import.
   * This differs from the parameter level sensitivity which also prevents the parameter value from being displayed in the plan.
   */
  isSensitive?: boolean;

  /**
   * An optional description of the resource. This does not affect the behavior of the resource.
   */
  description?: string;

  /**
   * Allow multiple of the same resource to unique. Set truthy if
   * multiples are allowed, for example for applications, there can be multiple copy of the same application installed
   * on the system. Or there can be multiple git repos. Defaults to false.
   */
  allowMultiple?: {

    /**
     * A set of parameters that uniquely identifies a resource. The value of these parameters is used to determine which
     * resource is which when multiple can exist at the same time. Defaults to the required parameters inside the json
     * schema.
     *
     * For example:
     * If paramA is required, then if resource1.paramA === resource2.paramA then are the same resource.
     * If resource1.paramA !== resource1.paramA, then they are different.
     */
    identifyingParameters?: string[];

    /**
     * If multiple copies are allowed then a matcher must be defined to match the desired
     * config with one of the resources currently existing on the system. Return null if there is no match.
     *
     * @param current An array of resources found installed on the system
     * @param desired The desired config to match.
     *
     * @return The matched resource.
     */
    matcher?: (desired: Partial<T>, current: Partial<T>) => boolean;

    /**
     * This method if supported by the resource returns an array of parameters that represent all of the possible
     * instances of a resource on the system. An example of this is for the git-repository resource, this method returns
     * a list of directories which are git repositories.
     */
    findAllParameters?: () => Promise<Array<Partial<T>>>
  } | boolean

  /**
   * An array of type ids of resources that this resource depends on. This affects the order in which multiple resources are
   * planned and applied.
   */
  dependencies?: string[];

  /**
   * Type ids of resources that must exist for this resource to work (ex: `homebrew` for a resource installed with brew,
   * `xcode-tools` for a resource that runs git, make or a compiler on macOS). Unlike {@link dependencies}, which only
   * orders resources that are already in the config, the CLI adds a default config for any required type that is
   * missing. Required resources are always applied first.
   *
   * A list applies on every OS. Requirements that depend on the OS are a list per OS, keyed like a config's `os`
   * field: `{ macOS: ['homebrew'], linux: ['curl'] }`. The CLI gets the list of the OS the plugin runs on, and
   * {@link describeResources} keeps every OS for the registry, so don't branch on the OS here
   * (`Utils.isMacOS() ? [...] : []`): the registry would only see one of them. Defaults to `[]` (nothing is required).
   */
  requires?: Requires;

  /**
   * Options for configuring parameters operations including overriding the equals function, adding default values,
   * applying input transformations, marking values sensitive and attaching stateful parameters.
   *
   * Keys are top level parameter names or (only when a nested value needs a setting) typed paths into the config,
   * ex: `'envFiles[*].contents[*].value': { isSensitive: true }`. See {@link ParameterSettings}.
   */
  parameterSettings?: ParameterSettings<T>;

  /**
   * A config level transformation that is only applied to the user supplied desired config. This transformation is allowed
   * to add, remove or modify keys as well as values. Changing this transformation for existing libraries will mess up existing states.
   *
   * @param desired
   */
  transformation?: InputTransformation;

  /**
   * How the resource is refreshed from a partial config. Used by `codify import`, `codify refresh` and `codify destroy`,
   * which only have some of the parameters (or none). By default `refresh()` is called with every parameter set to
   * null, plus the values the user gave, and the result is the imported config.
   *
   * ```
   * // alias: { alias (required): string; value: string }
   * // codify import alias: the user is asked for `alias`, then refresh({ alias: 'gs', value: null }) is called
   * ```
   */
  refreshInput?: {
    /**
     * Parameters the user must give before the resource can be imported or destroyed. Defaults to
     * `allowMultiple.identifyingParameters`, else the `required` of the schema. Must be set when the schema has a
     * complex `required` (`oneOf`, `anyOf`, `allOf`, `if` / `then` / `else`).
     */
    requiredParameters?: Array<keyof T & string>;

    /**
     * The parameters passed to `refresh()`. Defaults to every parameter of the schema.
     */
    keys?: Array<keyof T & string>;

    /**
     * Values passed to `refresh()` for parameters the user didn't give, in place of null (ex: `{ hosts: [] }`). Must be
     * in {@link keys} when keys is set.
     */
    defaultValues?: Partial<T>;

    /**
     * Builds the input of `refresh()` for imports. Only for inputs {@link keys} and {@link defaultValues} can't express:
     * when set, they are ignored for imports (destroys still use them).
     */
    map?: (input: Partial<T>, context: RefreshContext<T>) => Partial<T>;
  };

  /**
   * How the resource is imported (`codify import`, `codify init`, `codify refresh`).
   */
  import?: {
    /**
     * The resource can't be imported (ex: action). Only use this for resources that truly can't be imported. If the
     * resource conflicts with another one during import all (ex: `alias` and `aliases` manage the same state) use
     * {@link supersededBy} instead.
     */
    disabled?: boolean;

    /**
     * The type id of another resource that manages the same system state as this one, typically the plural version of
     * this resource (ex: `alias` is superseded by `aliases`, `git-repository` by `git-repositories`).
     *
     * When both resources are imported automatically (`codify init` / `codify import` with no arguments), this resource
     * is skipped so the same state isn't imported twice. It can still be imported directly (`codify import alias`),
     * planned, applied and destroyed, and its instances can still be discovered with
     * {@link allowMultiple.findAllParameters}.
     */
    supersededBy?: string;
  };

  /**
   * How the resource is destroyed (`codify destroy`).
   */
  destroy?: {
    /**
     * - `resource` (default): the resource itself is removed. If parameters are marked
     *   {@link ParameterSetting.destroyItems}, the CLI asks which items to remove, or whether to remove the resource.
     * - `itemsOnly`: the resource can't be removed itself (ex: apt, npm). Destroying it removes the items of the
     *   parameters marked {@link ParameterSetting.destroyItems} (planned as a modify that empties them). At least one
     *   parameter must be marked.
     * - `never`: the resource can't be destroyed.
     */
    mode?: 'itemsOnly' | 'never' | 'resource';

    /**
     * Call the stateful parameters' `remove()` before the resource is destroyed, for items that must be uninstalled
     * before the resource itself can be. Defaults to false.
     */
    removeStatefulParametersFirst?: boolean;
  };

  /**
   * Information for the resource registry (codifycli.com/resources) and editors. Doesn't change how the resource works.
   */
  registry?: {
    /**
     * The config added when the resource is added in an editor, with prefilled values.
     */
    defaultConfig?: Partial<T>;

    /**
     * Example configs that show how to use the resource. They can include other resources as well.
     */
    exampleConfigs?: ExampleConfigs;

    /**
     * The category the resource is listed under.
     */
    category?: ResourceCategory;

    /**
     * Search terms that aren't already in the type or the description: what the tool is for, the languages it serves,
     * other names it goes by. Lowercase, ex: `['node', 'javascript', 'version-manager']`.
     */
    keywords?: string[];

    /**
     * The website of the tool the resource installs or configures (ex: `https://brew.sh`). Leave it out for resources
     * without an upstream project, like shell aliases.
     */
    homepage?: string;

    /**
     * Resource types that do the same job (ex: `['fnm', 'asdf']` for nvm). The registry shows the link on both pages,
     * so a pair only needs to be declared on one side.
     */
    alternatives?: string[];
  };
}

/**
 * The type of a parameter value. This is mainly used to pick a pre-set equality method (and for some types an input
 * transformation) for comparing the current config with the desired config.
 *
 * When omitted, the type is inferred from the schema where possible (`string`, `number`, `boolean`, `array`, `object`).
 * Types that the schema can't express, such as `directory`, `file` and `version`, must be declared. `file` works like
 * `directory` (`~` and variables expanded, paths compared as paths) and suggests files as well as folders.
 */
export type ParameterSettingType =
  'any'
  | 'array'
  | 'boolean'
  | 'directory'
  | 'file'
  | 'number'
  | 'object'
  | 'string'
  | 'version';

/**
 * Settings for a single parameter (or, using a nested path key, a value nested inside a parameter). Options for
 * configuring parameter operations including overriding the equals function, adding default values, applying input
 * transformations, marking values as sensitive and attaching stateful parameters.
 *
 * Settings marked *(top level only)* are only allowed on top level parameters. Nested paths (`a[*].b`, `a.*`) may use
 * {@link NestedParameterSetting} options only.
 */
export interface ParameterSetting<V = any> extends NestedParameterSetting, VersionHooks {
  /**
   * One of the optional parameters most people set (ex: `formulae` and `casks` of homebrew, `email` and `username` of
   * git). The CLI asks for them when the resource is applied by name (`codify apply homebrew`), and the user can leave
   * them empty; they are never asked for resources declared in a config file. Editors show them before the other
   * optional parameters. Required parameters are always asked and shown first, so they can't be marked.
   * *(top level only)*
   */
  primary?: boolean;

  /**
   * The parameter holds a list of items the resource manages, typically the packages of a package manager (`formulae`
   * of homebrew) or the versions of a version manager (`nodeVersions` of nvm). Destroying the resource removes every
   * one of these items, including the ones not in the user's config, so `codify destroy` asks which items to remove
   * (planned as a modify that removes only those) or whether to remove the resource itself. See
   * {@link ResourceSettings.destroy}. Array parameters only: stateful ones remove items with `removeItem()`, others
   * with `modify()`. *(top level only)*
   */
  destroyItems?: NonNullable<V> extends readonly unknown[] ? boolean : never;

  /**
   * Values to suggest while the user writes this parameter (the CLI's prompts, the dashboard's editor when a CLI is
   * connected). Runs on the user's machine with what they typed and the other parameters being edited. Without it,
   * version parameters suggest their keywords and the values of the other version parameters, `directory` / `file`
   * parameters the folders (and files) under what's typed. Return [] when there's nothing to suggest.
   * *(top level only)*
   */
  suggest?: (query: string, parameters: Record<string, unknown>) => Promise<string[]>;

  /**
   * Default value for the parameter. If a value is not provided in the config, then this value will be used.
   * *(top level only)*
   */
  default?: unknown;

  /**
   * A transformation of the input value for this parameter. Two transformations need to be provided: to (from desired to
   * the internal type), and from (from the internal type back to desired). All transformations need to be bi-directional
   * to support imports properly. *(top level only)*
   */
  transformation?: InputTransformation;

  /**
   * Chose if the resource can be modified instead of re-created when there is a change to this parameter.
   * Defaults to false (re-create). Stateful parameters are always modified. *(top level only)*
   *
   * Examples:
   * 1. Settings like git user name and git user email that have setter calls and don't require the re-installation of git
   * 2. AWS profile secret keys that can be updated without the re-installation of AWS CLI
   */
  canModify?: boolean;

  /**
   * This option allows the plan to skip this parameter entirely as it is used for setting purposes only. The value
   * of this parameter is used to configure the resource or other parameters. *(top level only)*
   *
   * Examples:
   * 1. homebrew.onlyPlanUserInstalled option will tell homebrew to filter by --installed-on-request. But the value,
   * of the parameter itself (true or false) does not have an impact on the plan
   */
  setting?: boolean;

  /**
   * Attach a stateful parameter. A stateful parameter is a sub-resource that can hold its own state but is still tied
   * to the overall state of the resource. For example 'homebrew' is represented as a resource and taps, formulas and
   * casks are represented as stateful parameters. A formula can be installed, modified and removed (has state) but it
   * is still tied to the lifecycle of homebrew. *(top level only)*
   *
   * The stateful parameter's own `getSettings()` provides defaults; any option set here takes precedence.
   */
  stateful?: ArrayStatefulParameter<any, any> | StatefulParameter<any, any>;

  /**
   * The order multiple stateful parameters should be applied in. The order is applied in ascending order (1, 2, 3...).
   * *(top level only, stateful parameters only)*
   */
  order?: number;
}

/**
 * What a `releases` hook returns: the release numbers, or an object when the source also says which releases are LTS
 * or names its latest release.
 */
export type VersionReleases = string[] | {
  versions: string[];
  /** The LTS releases. Needed for `lts: true`. Ranges and `current` prefer them. */
  lts?: string[];
  /** The release the source calls latest (npm's dist-tags). Otherwise the newest plain release number is used. */
  latest?: string;
};

/**
 * Optional hooks of a version parameter (`type: 'version'`, or a list with `itemType: 'version'`). Every hook is
 * optional and each one makes Codify do more during the plan instead of leaving it to the resource during apply:
 *
 * | Hooks | What works |
 * |---|---|
 * | none | matching only: an installed version that fits the config (`1.10`, `>=1.4`, `current`) is no change. `latest` installs once and isn't upgraded. Anything unmet reaches the resource as written |
 * | `latest` | `latest` is upgraded and the plan shows the release it installs |
 * | `exists` | a release number that doesn't exist fails the plan instead of the apply |
 * | `releases` | all of the above, plus ranges and partial versions are resolved to a release |
 * | `lts` | the `lts` keyword. Without it, `lts` fails validation |
 *
 * Results are cached for an hour (in `~/.codify/cache/releases`), per resource, parameter and identifying parameters.
 * Nothing is fetched when what's installed already fits the config. When a lookup fails (offline, or the tool that
 * lists the releases isn't installed yet), the plan doesn't fail: the value is resolved again right before it is
 * applied, and reaches the resource as written if it still can't be.
 */
export interface VersionHooks<C = any> {
  /** Every release that can be installed. Only called to resolve a range or partial version, or when no other hook answers. */
  releases?: (config: Partial<C>) => Promise<VersionReleases>;

  /** The newest release, when the source answers that more cheaply than the whole list. */
  latest?: (config: Partial<C>) => Promise<null | string>;

  /** Whether one release exists, when the source answers that more cheaply than the whole list. */
  exists?: (version: string, config: Partial<C>) => Promise<boolean>;

  /**
   * The tool has LTS releases: `true` when `releases` returns them (`{ versions, lts }`), or a hook returning the newest
   * LTS release. Turns on the `lts` keyword.
   */
  lts?: ((config: Partial<C>) => Promise<null | string>) | true;
}

/**
 * Settings that can be applied to nested values using a path key (ex: `'envFiles[*].contents[*].value'`) as well
 * as to top level parameters.
 */
export interface NestedParameterSetting {
  /**
   * The type of the value. See {@link ParameterSettingType} for the available options. Inferred from the schema when
   * omitted.
   */
  type?: ParameterSettingType;

  /**
   * Mark the value as sensitive. Defaults to false. This has two side effects:
   * 1. When displaying this value in the plan, it will be replaced with asterisks
   * 2. When importing, resources with sensitive values will be skipped unless the user explicitly allows it.
   *
   * On a nested path only the matching values are sensitive (ex: the `value` of every env entry, not the whole array).
   */
  isSensitive?: boolean;

  /**
   * Customize the equality comparison for this value. This is used in the diffing algorithm for generating the plan.
   * This value will override the pre-set equality function from the type and any nested settings. Return true if the
   * desired value is equivalent to the current value.
   */
  isEqual?: (desired: any, current: any) => boolean;

  /**
   * *(arrays only)* The type of the array elements. Shorthand for setting `type` on the `param[*]` path.
   */
  itemType?: ParameterSettingType;

  /**
   * *(arrays only)* An element level equality function. Arrays are compared ignoring order using this method. Shorthand
   * for setting `isEqual` on the `param[*]` path. Defaults to the element type's equality (or nested settings).
   */
  isElementEqual?: (desired: any, current: any) => boolean;

  /**
   * *(arrays of objects only)* The field (or fields) that identify an element, for example `'name'` for a list of
   * env files or `'alias'` for a list of aliases. Two elements with the same key are the same item, even if their other
   * fields differ.
   *
   * The key is used to filter the current array in stateless mode, so items on the system that aren't declared are
   * not removed and a changed item shows up as a modification instead of an addition.
   */
  key?: string | string[];

  /**
   * *(arrays and objects)* Filter the refreshed value by the desired value in stateless mode, so items currently on the
   * system but not declared don't show up in the plan. Defaults to true.
   *
   * - Arrays: elements are kept when they match a desired element (by {@link key} if set, otherwise by element equality).
   * - Objects: only the keys present in desired are kept.
   *
   * <b>For example, for the nvm resource:</b>
   * <ul>
   *   <li>Desired (20.18.0, 18.9.0, 16.3.1)</li>
   *   <li>Current (20.18.0, 22.1.3, 12.1.0)</li>
   * </ul>
   *
   * Without filtering the plan will be:
   * (~20.18.0, +18.9.0, +16.3.1, -22.1.3, -12.1.0)<br>
   * With filtering the plan is: (~20.18.0, +18.9.0, +16.3.1)
   *
   * Pass a function for custom filtering, or false to disable it. For objects the function receives and returns
   * objects (typed as arrays for convenience since arrays are by far the common case).
   */
  filterInStatelessMode?: ((desired: any[], current: any[]) => any[]) | boolean;
}

/**
 * Parameter settings for a resource config `T`. Keys are top level parameter names or nested paths into the config:
 *
 * ```ts
 * parameterSettings: {
 *   dir: { type: 'directory' },
 *   envFiles: { canModify: true, key: 'name' },
 *   'envFiles[*].contents': { key: 'key' },
 *   'envFiles[*].contents[*].value': { isSensitive: true },
 * }
 * ```
 */
export type ParameterSettings<T> =
  { [K in keyof T]?: ParameterSetting<T[K]> }
  & { [P in NestedConfigPath<T>]?: NestedParameterSetting };

export function resolveMatcher<T extends StringIndexedObject>(
  settings: ParsedResourceSettings<T>
): (desired: Partial<T>, current: Partial<T>) => boolean {
  return typeof settings.allowMultiple === 'boolean' || !settings.allowMultiple?.matcher
    ? ((desired: Partial<T>, current: Partial<T>) => {
      if (!desired || !current) {
        return false;
      }

      if (!settings.allowMultiple) {
        throw new Error(`Matching only works when allow multiple is enabled. Type: ${settings.id}`)
      }

      const requiredParameters = typeof settings.allowMultiple === 'object'
        ? settings.allowMultiple?.identifyingParameters ?? (settings.schema?.required as string[]) ?? []
        : (settings.schema?.required as string[]) ?? []

      return requiredParameters.every((key) => {
        const currentParameter = current[key];
        const desiredParameter = desired[key];

        // If both desired and current don't have a certain parameter then we assume they are the same
        if (!currentParameter && !desiredParameter) {
          return true;
        }

        if (!currentParameter) {
          console.warn(`Unable to find required parameter for current ${currentParameter}`)
          return false;
        }

        if (!desiredParameter) {
          console.warn(`Unable to find required parameter for current ${currentParameter}`)
          return false;
        }

        const isEq = settings.parameterSettings[key]?.isEqual;
        return isEq ? isEq(desiredParameter, currentParameter) : currentParameter === desiredParameter;
      })
    })
    : settings.allowMultiple.matcher
}
