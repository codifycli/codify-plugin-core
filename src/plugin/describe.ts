import { GetResourceInfoResponseData, InitializeResponseData } from '@codifycli/schemas';
import { JSONSchemaType } from 'ajv';

import { Resource } from '../resource/resource.js';
import { ResourceController } from '../resource/resource-controller.js';
import { RequiresByOs, requiresByOs } from '../resource/requires.js';
import { VirtualResource } from '../resource/virtual-resource.js';

/**
 * A resource in the initialize response. `requiresByOs` is added here until `@codifycli/schemas` 2.7 is published (the
 * response allows extra fields).
 */
export type ResourceDefinition = InitializeResponseData['resourceDefinitions'][number] & {
  /**
   * What the resource requires on each OS it supports, also OSes other than the one the plugin runs on. The CLI on
   * Windows uses it to add required resources for WSL before WSL can answer.
   */
  requiresByOs?: RequiresByOs;
};

/**
 * Sensitive parameters as sent to the CLI. A sensitive resource without sensitive parameters gets '*': the import
 * sensitivity check only checks that a sensitive parameter exists, whereas the parameter blocking one blocks on a
 * specific sensitive parameter.
 */
function sensitiveParameters(controller: ResourceController<any>): string[] {
  const parameters = [...controller.parsedSettings.sensitiveParameters];
  if (controller.settings.isSensitive && parameters.length === 0) {
    parameters.push('*');
  }

  return parameters;
}

/**
 * The resource as the initialize response describes it to the CLI. `requires` is the list of this machine's OS,
 * `requiresByOs` the lists of every OS it supports.
 */
export function resourceDefinition(controller: ResourceController<any>): ResourceDefinition {
  const { destroyMode, destroyItemParameters, primaryParameters } = controller.parsedSettings;
  const virtual = controller.resource instanceof VirtualResource ? controller.resource : null;
  const importSettings = controller.settings.import;

  return {
    type: controller.typeId,
    dependencies: controller.dependencies,
    requires: controller.requires,
    requiresByOs: requiresByOs(controller.settings.requires, controller.settings.operatingSystems),
    sensitiveParameters: sensitiveParameters(controller),
    operatingSystems: controller.settings.operatingSystems,
    linuxDistros: controller.settings.linuxDistros,
    primaryParameters: primaryParameters.length > 0 ? primaryParameters : undefined,
    import: importSettings?.disabled || importSettings?.supersededBy
      ? { disabled: importSettings.disabled || undefined, supersededBy: importSettings.supersededBy }
      : undefined,
    destroy: destroyMode !== 'resource' || destroyItemParameters.length > 0
      ? {
        mode: destroyMode === 'resource' ? undefined : destroyMode,
        itemParameters: destroyItemParameters.length > 0 ? destroyItemParameters : undefined,
      }
      : undefined,
    ...(virtual ? { virtual: true, providers: virtual.providerTypes() } : {}),
  };
}

/** The resource as the getResourceInfo response describes it (schema, refresh inputs, registry metadata). */
export function resourceInfo(controller: ResourceController<any>, pluginName: string): GetResourceInfoResponseData {
  const { settings } = controller;
  const schema = controller.parsedSettings.schema as JSONSchemaType<any> | undefined;
  const requiredPropertyNames = (
    settings.refreshInput?.requiredParameters
    ?? (typeof settings.allowMultiple === 'object' ? settings.allowMultiple.identifyingParameters : null)
    ?? schema?.required
    ?? undefined
  ) as any;

  return {
    plugin: pluginName,
    type: controller.typeId,
    dependencies: controller.dependencies,
    schema: schema as Record<string, unknown> | undefined,
    refreshInput: {
      requiredParameters: requiredPropertyNames ?? null,
    },
    operatingSystems: settings.operatingSystems,
    linuxDistros: settings.linuxDistros,
    sensitiveParameters: sensitiveParameters(controller),
    allowMultiple: settings.allowMultiple !== undefined && settings.allowMultiple !== false,
    registry: settings.registry,
  };
}

export interface ResourceDescription {
  /** What the CLI receives in the initialize response, for the OS this runs on */
  definition: ResourceDefinition;
  /** What the CLI receives from getResourceInfo */
  info: GetResourceInfoResponseData;
  /** `requires` on every OS the resource supports, whatever OS this runs on */
  requires: RequiresByOs;
}

/**
 * Describes resources without running them, for plugin builds that collect metadata for a registry. It reads
 * getSettings() and builds what the CLI would receive, but starts no shell and needs no CLI: import the plugin's
 * resources and call it directly. Nothing here is sent over IPC. `requires` is kept for every OS, so it doesn't depend on
 * the machine the build runs on.
 */
export function describeResources(pluginName: string, resources: Array<Resource<any>>): ResourceDescription[] {
  return resources.map((resource) => {
    const controller = new ResourceController(resource);
    return {
      definition: resourceDefinition(controller),
      info: resourceInfo(controller, pluginName),
      requires: requiresByOs(controller.settings.requires, controller.settings.operatingSystems),
    };
  });
}
