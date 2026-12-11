import { LinuxDistro, OS, StringIndexedObject } from '@codifycli/schemas';
import { JSONSchemaType } from 'ajv';
import { z, ZodObject } from 'zod';

import { StatefulParameterController } from '../stateful-parameter/stateful-parameter-controller.js';
import { parseParameterSettings, ParsedParameterSetting } from './parsed-parameter-setting.js';
import {
  InputTransformation,
  resolveMatcher,
  ResourceSettings,
} from './resource-settings.js';
import { Requires } from './requires.js';

export type { ParsedParameterSetting } from './parsed-parameter-setting.js';

export class ParsedResourceSettings<T extends StringIndexedObject> implements Omit<ResourceSettings<T>, 'parameterSettings'> {
  private cache = new Map<string, unknown>();
  id!: string;
  description?: string;

  schema?: Partial<JSONSchemaType<T | any>>;

  /** The original Zod schema when the resource was defined with one. Used to run refinements during validation. */
  zodSchema?: ZodObject;
  allowMultiple?: {
    identifyingParameters?: string[];
    matcher?: (desired: Partial<T>, current: Partial<T>) => boolean;
    findAllParameters?: () => Promise<Array<Partial<T>>>
  } | boolean;

  dependencies?: string[] | undefined;
  requires?: Requires | undefined;
  transformation?: InputTransformation;

  operatingSystems!: Array<OS>;
  linuxDistros?: Array<LinuxDistro>;

  isSensitive?: boolean;


  private settings: ResourceSettings<T>;

  constructor(settings: ResourceSettings<T>) {
    this.settings = settings;
    const { parameterSettings, schema, ...rest } = settings;

    Object.assign(this, rest);

    if (schema) {
      this.zodSchema = schema instanceof ZodObject ? schema : undefined;
      this.schema = schema instanceof ZodObject
        ? z.toJSONSchema(schema.strict(), {
          target: 'draft-7',
          // Input mode: fields with a .default() are optional for the user
          io: 'input',
          override(ctx) {
            // Input mode leaves nested objects open. Keep them closed like output mode unless the object is .loose()
            const def = (ctx.zodSchema as any)._zod?.def;
            if (def?.type === 'object' && def.catchall === undefined && ctx.jsonSchema.additionalProperties === undefined) {
              ctx.jsonSchema.additionalProperties = false;
            }

            if (ctx.path.length === 0) {
              ctx.jsonSchema.title = settings.id;
              ctx.jsonSchema.description = schema.description ?? settings.description ?? `${settings.id} resource. Can be used to manage ${settings.id}`;
              // .strict() returns a new schema without the root .meta(), so copy it over (ex: $comment, oneOf)
              const { description: _description, id: _id, title: _title, ...rootMeta } = (schema.meta() ?? {}) as Record<string, unknown>;
              Object.assign(ctx.jsonSchema, rootMeta);
            }
          }
        }) as JSONSchemaType<T>
        : schema;
    }

    this.validateSettings();
  }

  get typeId(): string {
    return this.id;
  }

  get destroyMode(): 'itemsOnly' | 'never' | 'resource' {
    return this.settings.destroy?.mode ?? 'resource';
  }

  get canDestroy(): boolean {
    return this.destroyMode === 'resource';
  }

  /** Array parameters holding the items of the resource (ex: homebrew formulae). See ParameterSetting.destroyItems. */
  get destroyItemParameters(): string[] {
    return this.getFromCacheOrCreate('destroyItemParameters', () =>
      Object.values(this.parameterSettings as Record<string, ParsedParameterSetting>)
        .filter((p) => p.destroyItems)
        .map((p) => p.name)
    );
  }

  /** The resource itself can't be destroyed: destroying it only removes its items (ex: apt, npm). */
  get destroyItemsOnly(): boolean {
    return this.destroyMode === 'itemsOnly';
  }

  /** The optional parameters most people set. See ParameterSetting.primary. */
  get primaryParameters(): string[] {
    return this.getFromCacheOrCreate('primaryParameters', () =>
      Object.values(this.parameterSettings as Record<string, ParsedParameterSetting>)
        .filter((p) => p.primary)
        .map((p) => p.name)
    );
  }

  get removeStatefulParametersFirst(): boolean {
    return Boolean(this.settings.destroy?.removeStatefulParametersFirst);
  }

  /**
   * The normalized settings of every parameter that has settings (top level or nested), keyed by top level parameter.
   */
  get parameterSettings(): Record<keyof T, ParsedParameterSetting> {
    return this.getFromCacheOrCreate('parameterSettings', () => parseParameterSettings(
      this.id,
      (this.settings.parameterSettings ?? {}) as Record<string, any>,
      this.schema as Record<string, any> | undefined,
    )) as Record<keyof T, ParsedParameterSetting>;
  }

  get statefulParameters(): Map<keyof T, StatefulParameterController<T, T[keyof T]>> {
    return this.getFromCacheOrCreate('statefulParameters', () => new Map(
      Object.entries(this.parameterSettings as Record<string, ParsedParameterSetting>)
        .filter(([, v]) => v.stateful)
        .map(([k, v]) => [k, v.stateful!] as const)
    ) as Map<keyof T, StatefulParameterController<T, T[keyof T]>>);
  }

  /** Top level parameters that are sensitive or contain sensitive values. */
  get sensitiveParameters(): string[] {
    return Object.entries(this.parameterSettings as Record<string, ParsedParameterSetting>)
      .filter(([, v]) => v.isSensitive)
      .map(([k]) => k);
  }

  get defaultValues(): Partial<Record<keyof T, unknown>> {
    return this.getFromCacheOrCreate('defaultValues', () => Object.fromEntries(
      Object.entries(this.parameterSettings as Record<string, ParsedParameterSetting>)
        .filter(([, v]) => v.default !== undefined)
        .map(([k, v]) => [k, v.default] as const)
    ) as Partial<Record<keyof T, unknown>>);
  }

  get inputTransformations(): Partial<Record<keyof T, InputTransformation>> {
    return this.getFromCacheOrCreate('inputTransformations', () => Object.fromEntries(
      Object.entries(this.parameterSettings as Record<string, ParsedParameterSetting>)
        .filter(([, v]) => v.transformation !== undefined)
        .map(([k, v]) => [k, v.transformation] as const)
    ) as Partial<Record<keyof T, InputTransformation>>);
  }

  get statefulParameterOrder(): Map<keyof T, number> {
    return this.getFromCacheOrCreate('stateParameterOrder', () => {
      const entries = Object.entries(this.parameterSettings as Record<string, ParsedParameterSetting>)
        .filter(([, v]) => v.stateful)

      const orderedEntries = entries.filter(([, v]) => v.order !== undefined)
      const unorderedEntries = entries.filter(([, v]) => v.order === undefined)

      orderedEntries.sort((a, b) => a[1].order! - b[1].order!);

      const resultArray = [
        ...orderedEntries.map(([k]) => k),
        ...unorderedEntries.map(([k]) => k)
      ]

      return new Map(resultArray.map((key, idx) => [key, idx]));
    });
  }

  get matcher(): (desired: Partial<T>, current: Partial<T>) => boolean {
    return resolveMatcher(this);
  }

  private validateSettings(): void {
    // Parsing validates every parameter setting (paths, nested settings, stateful parameters)
    const parsedParameters = this.parameterSettings as Record<string, ParsedParameterSetting>;

    if (Object.entries(parsedParameters).some(([k, v]) =>
      v.stateful
      && typeof this.settings.allowMultiple === 'object' && this.settings.allowMultiple?.identifyingParameters?.includes(k))) {
      throw new Error(`Resource: ${this.id}. Stateful parameters are not allowed to be identifying parameters for allowMultiple.`)
    }

    const schema = this.schema as JSONSchemaType<any>;
    const hasConditionalRequired = ['oneOf', 'anyOf', 'allOf', 'then', 'else'].some((k) => {
      const branches = schema?.[k];
      return Array.isArray(branches) ? branches.some((s) => s?.required) : Boolean(branches?.required);
    });
    if (hasConditionalRequired && !this.settings.refreshInput?.requiredParameters) {
      throw new Error(`In the schema of ${this.settings.id}, a conditional required was declared (within anyOf, allOf, oneOf, else, or then) but ` +
        'refreshInput.requiredParameters was not found in the resource settings. Codify uses the required parameters to ' +
        'determine what to ask users before imports and destroys. It can\'t tell which parameters are needed when ' +
        'required is declared conditionally.'
      )
    }

    const notInSchema = (keys: string[] | undefined) => (schema ? (keys ?? []).filter((k) => !schema.properties?.[k]) : []);
    const fail = (message: string) => {
      throw new Error(`Resource: ${this.id}. ${message}`);
    }

    const required = new Set<string>((schema?.required ?? []) as string[]);
    const requiredPrimary = this.primaryParameters.filter((p) => required.has(p));
    if (requiredPrimary.length > 0) {
      fail(`Required parameters are always asked, so they can't be marked primary: ${requiredPrimary.join(', ')}`);
    }

    if (this.destroyMode === 'itemsOnly' && this.destroyItemParameters.length === 0) {
      fail('destroy.mode \'itemsOnly\' needs at least one parameter marked destroyItems');
    }

    const { requiredParameters, keys, defaultValues } = this.settings.refreshInput ?? {};
    const invalidRequired = notInSchema(requiredParameters);
    if (invalidRequired.length > 0) {
      fail(`refreshInput.requiredParameters must be parameters of the schema: ${invalidRequired.join(', ')}`);
    }

    const invalidKeys = notInSchema(keys);
    if (invalidKeys.length > 0) {
      fail(`refreshInput.keys must be parameters of the schema: ${invalidKeys.join(', ')}`);
    }

    const defaultKeys = Object.keys(defaultValues ?? {});
    const invalidDefaults = [...notInSchema(defaultKeys), ...(keys ? defaultKeys.filter((k) => !keys.includes(k)) : [])];
    if (invalidDefaults.length > 0) {
      fail(`refreshInput.defaultValues must be parameters of the schema${keys ? ' listed in refreshInput.keys' : ''}: ${[...new Set(invalidDefaults)].join(', ')}`);
    }
  }

  private getFromCacheOrCreate<T2>(key: string, create: () => T2): T2 {
    if (this.cache.has(key)) {
      return this.cache.get(key) as T2
    }

    const result = create();

    this.cache.set(key, result)
    return result;
  }
}
