import { describe, expect, it } from 'vitest';
import { Plan } from './plan.js';
import { OS, ParameterOperation, ResourceOperation, StringIndexedObject } from '@codifycli/schemas';
import { TestConfig, TestResource } from '../utils/test-utils.test.js';
import { ResourceController } from '../resource/resource-controller.js';
import { ParsedResourceSettings } from '../resource/parsed-resource-settings.js';
import { ResourceSettings } from '../resource/resource-settings.js';
import { Resource } from '../resource/resource.js';
import { ArrayStatefulParameter } from '../stateful-parameter/stateful-parameter.js';

describe('Plan entity tests', () => {
  it('Adds default values properly when plan is parsed from request (Create)', () => {
    const resource = createTestResource()
    const controller = new ResourceController(resource);

    const plan = Plan.fromResponse({
      operation: ResourceOperation.CREATE,
      resourceType: 'type',
      parameters: [{
        name: 'propB',
        operation: ParameterOperation.ADD,
        previousValue: null,
        newValue: 'propBValue'
      }],
      isStateful: false,
    }, controller.parsedSettings.defaultValues);

    expect(plan.currentConfig).to.be.null;

    expect(plan.desiredConfig).toMatchObject({
      propA: 'defaultA',
      propB: 'propBValue',
    })

    expect(plan.changeSet.parameterChanges
      .every((pc) => pc.operation === ParameterOperation.ADD)
    ).to.be.true;
  })

  it('Adds default values properly when plan is parsed from request (Destroy)', () => {
    const resource = createTestResource()
    const controller = new ResourceController(resource);

    const plan = Plan.fromResponse({
      operation: ResourceOperation.DESTROY,
      resourceType: 'type',
      parameters: [{
        name: 'propB',
        operation: ParameterOperation.REMOVE,
        previousValue: 'propBValue',
        newValue: null,
      }],
      isStateful: false,
    }, controller.parsedSettings.defaultValues);

    expect(plan.currentConfig).toMatchObject({
      propA: 'defaultA',
      propB: 'propBValue',
    })

    expect(plan.desiredConfig).to.be.null;

    expect(plan.changeSet.parameterChanges
      .every((pc) => pc.operation === ParameterOperation.REMOVE)
    ).to.be.true;
  })

  it('Adds default values properly when plan is parsed from request (No-op)', () => {
    const resource = createTestResource()
    const controller = new ResourceController(resource);

    const plan = Plan.fromResponse({
      operation: ResourceOperation.NOOP,
      resourceType: 'type',
      parameters: [{
        name: 'propB',
        operation: ParameterOperation.NOOP,
        previousValue: 'propBValue',
        newValue: 'propBValue',
      }],
      isStateful: false,
    }, controller.parsedSettings.defaultValues);

    expect(plan.currentConfig).toMatchObject({
      propA: 'defaultA',
      propB: 'propBValue',
    })

    expect(plan.desiredConfig).toMatchObject({
      propA: 'defaultA',
      propB: 'propBValue',
    })

    expect(plan.changeSet.parameterChanges
      .every((pc) => pc.operation === ParameterOperation.NOOP)
    ).to.be.true;
  })

  it('Does not add default value if a value has already been specified', () => {
    const resource = createTestResource()
    const controller = new ResourceController(resource);

    const plan = Plan.fromResponse({
      operation: ResourceOperation.CREATE,
      resourceType: 'type',
      parameters: [{
        name: 'propB',
        operation: ParameterOperation.ADD,
        previousValue: null,
        newValue: 'propBValue',
      }, {
        name: 'propA',
        operation: ParameterOperation.ADD,
        previousValue: null,
        newValue: 'propAValue',
      }],
      isStateful: false,
    }, controller.parsedSettings.defaultValues);

    expect(plan.currentConfig).to.be.null

    expect(plan.desiredConfig).toMatchObject({
      propA: 'propAValue',
      propB: 'propBValue',
    })

    expect(plan.changeSet.parameterChanges
      .every((pc) => pc.operation === ParameterOperation.ADD)
    ).to.be.true;
  })

  it('Returns the original resource names', () => {
    const plan = Plan.calculate<TestConfig>({
      desired: { propA: 'propA' },
      currentArray: [{ propA: 'propA2' }],
      state: null,
      core: {
        type: 'type',
        name: 'name1'
      },
      settings: new ParsedResourceSettings<TestConfig>({ id: 'type' }),
      isStateful: false,
    });

    expect(plan.toResponse()).toMatchObject({
      resourceType: 'type',
      resourceName: 'name1',
      operation: ResourceOperation.RECREATE
    })
  })

  it('Filters array parameters in stateless mode (by default)', async () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<any> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            propZ: { type: 'array', isElementEqual: (a, b) => b.includes(a) }
          }
        }
      }

      async refresh(): Promise<Partial<any> | null> {
        return {
          propZ: [
            '20.15.0',
            '20.15.1'
          ]
        }
      }
    }

    const controller = new ResourceController(resource);
    const plan = await controller.plan(
      { type: 'type' },
      { propZ: ['20.15'], } as any,
      null,
      false
    )

    expect(plan.changeSet.operation).to.eq(ResourceOperation.NOOP);
  })

  it('Filters array parameters in delete mode (when desired is null)', async () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<any> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            propZ: { type: 'array', isElementEqual: (a, b) => b.includes(a) }
          }
        }
      }

      async refresh(): Promise<Partial<any> | null> {
        return {
          propZ: [
            '20.15.0',
            '20.15.1'
          ]
        }
      }
    }

    const controller = new ResourceController(resource);
    const plan = await controller.plan(
      { type: 'type' },
      null,
      { propZ: ['20.15.0'], } as any,
      true
    )

    console.log(JSON.stringify(plan, null, 2));
    expect(plan).toMatchObject({
      id: expect.any(String),
      changeSet: expect.objectContaining({
        operation: ResourceOperation.DESTROY,
        parameterChanges: [
          expect.objectContaining({ operation: 'remove', name: 'propZ', previousValue: ['20.15.0'], newValue: null }),
        ],
      }),
      coreParameters: expect.objectContaining({
        type: 'type',
      }),
      isStateful: true,
    })
  })

  it('Treats an empty-after-filtering array as no current state (already destroyed)', async () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<any> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            propZ: { type: 'array', isElementEqual: (a, b) => a === b }
          }
        }
      }

      async refresh(): Promise<Partial<any> | null> {
        // The declared item is already gone from the system, but other unrelated items remain —
        // refresh() can't know which items belong to this resource's declared config, so it still
        // returns a non-empty object overall.
        return {
          propZ: ['some-other-unmanaged-item']
        }
      }
    }

    const controller = new ResourceController(resource);
    const plan = await controller.plan(
      { type: 'type' },
      null,
      { propZ: ['20.15.0'] } as any,
      true
    )

    expect(plan.changeSet.operation).to.eq(ResourceOperation.NOOP);
  })

  it('Doesn\'t filters array parameters if filtering is disabled', async () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<any> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            propZ: {
              type: 'array',
              canModify: true,
              isElementEqual: (a, b) => b.includes(a),
              filterInStatelessMode: false
            }
          }
        }
      }

      async refresh(): Promise<Partial<any> | null> {
        return {
          propZ: [
            '20.15.0',
            '20.15.1'
          ]
        }
      }
    }

    const controller = new ResourceController(resource);
    const plan = await controller.plan(
      { type: 'type' },
      { propZ: ['20.15'], } as any,
      null,
      false
    )

    expect(plan.changeSet).toMatchObject({
      operation: ResourceOperation.MODIFY,
      parameterChanges: expect.arrayContaining([
        expect.objectContaining({
          name: 'propZ',
          previousValue: expect.arrayContaining([
            '20.15.0',
            '20.15.1'
          ]),
          newValue: expect.arrayContaining([
            '20.15'
          ]),
          operation: 'modify'
        })
      ])
    })
  })

  it('Can use the requiredParameters to match the correct resources together', async () => {
    const resource1 = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            propA: { type: 'string' },
            propB: { type: 'string', canModify: true },
          },
          allowMultiple: {
            identifyingParameters: ['propA']
          }
        }
      }

      async refresh(): Promise<Partial<any> | null> {
        return [{
          propA: 'same',
          propB: 'old',
        }, {
          propA: 'different',
          propB: 'different',
        }]
      }
    }

    const controller = new ResourceController(resource1);
    const plan = await controller.plan(
      { type: 'type' },
      { propA: 'same', propB: 'new' },
      null,
      false
    )

    expect(plan.changeSet).toMatchObject({
      operation: ResourceOperation.MODIFY,
      parameterChanges: expect.arrayContaining([
        expect.objectContaining({
          name: 'propA',
          previousValue: 'same',
          newValue: 'same',
          operation: 'noop'
        }),
        expect.objectContaining({
          name: 'propB',
          previousValue: 'old',
          newValue: 'new',
          operation: 'modify'
        })
      ])
    })
  })

  it('Can use the schema to determine required parameters for multiple allowed', async () => {
    const resource1 = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            propA: { type: 'string' },
            propB: { type: 'string', canModify: true },
          },
          allowMultiple: true,
          schema: {
            '$schema': 'http://json-schema.org/draft-07/schema',
            '$id': 'https://www.codifycli.com/type.json',
            'type': 'object',
            'properties': {
              propA: { type: 'string' },
              propB: { type: 'string' }
            },
            required: ['propA']
          }
        }
      }

      async refresh(): Promise<Partial<any> | null> {
        return [{
          propA: 'same',
          propB: 'old',
        }, {
          propA: 'different',
          propB: 'different',
        }]
      }
    }

    const controller = new ResourceController(resource1);
    const plan = await controller.plan(
      { type: 'type' },
      { propA: 'same', propB: 'new' },
      null,
      false
    )

    expect(plan.changeSet).toMatchObject({
      operation: ResourceOperation.MODIFY,
      parameterChanges: expect.arrayContaining([
        expect.objectContaining({
          name: 'propA',
          previousValue: 'same',
          newValue: 'same',
          operation: 'noop'
        }),
        expect.objectContaining({
          name: 'propB',
          previousValue: 'old',
          newValue: 'new',
          operation: 'modify'
        })
      ])
    })
  })

  // Regression: a resource that exists but tracks no stateful items (e.g. `{ type: 'homebrew' }`
  // with no formulae/casks) refreshed to all-empty stateful arrays. Those were previously treated
  // as "no current parameters", so the post-apply validation plan re-planned it as a CREATE and
  // apply failed with "Additional changes are needed to complete apply."
  it('Stateful plans only remove items that are in the state but not in desired (item removal)', async () => {
    const removed: string[] = [];
    const added: string[] = [];

    // Everything installed on the system, most of it not in the config
    const installed = ['git-lfs', 'jq', 'wget', 'ffmpeg'];

    class InstalledParameter extends ArrayStatefulParameter<StatefulEmptyConfig, string> {
      async refresh(): Promise<string[] | null> {
        return [...installed];
      }

      async addItem(item: string): Promise<void> { added.push(item); }
      async removeItem(item: string): Promise<void> {
        removed.push(item);
        installed.splice(installed.indexOf(item), 1);
      }
    }

    const resource = new class extends Resource<StatefulEmptyConfig> {
      getSettings(): ResourceSettings<StatefulEmptyConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            formulae: { stateful: new InstalledParameter(), destroyItems: true },
          },
        }
      }

      async refresh(): Promise<Partial<StatefulEmptyConfig> | null> {
        return {};
      }

      async create(): Promise<void> {}
      async destroy(): Promise<void> {}
    };

    const controller = new ResourceController(resource);
    const plan = await controller.plan({ type: 'type' }, { formulae: ['jq'] }, { formulae: ['git-lfs', 'jq'] }, true);

    expect(plan.changeSet.operation).to.eq(ResourceOperation.MODIFY);
    expect(plan.changeSet.parameterChanges).toMatchObject([
      { name: 'formulae', operation: ParameterOperation.MODIFY, previousValue: expect.arrayContaining(['git-lfs', 'jq']), newValue: ['jq'] },
    ]);
    expect(plan.changeSet.parameterChanges[0].previousValue).toHaveLength(2);

    await controller.apply(plan);
    expect(removed).toEqual(['git-lfs']);
    expect(added).toEqual([]);

    // The validation plan after the apply (as in Plugin.apply: desired / previous values) must ignore the unmanaged items
    const validationPlan = await controller.plan({ type: 'type' }, plan.desiredConfig, plan.currentConfig, true, 'validationPlan');
    expect(validationPlan.changeSet.operation).to.eq(ResourceOperation.NOOP);
  })

  it('Destroys the items of a resource that cannot be destroyed itself (destroyItemsOnly)', async () => {
    const removed: string[] = [];
    let destroyed = false;

    const installed = ['curl', 'git', 'vim'];

    class PackagesParameter extends ArrayStatefulParameter<StatefulEmptyConfig, string> {
      async refresh(): Promise<string[] | null> {
        return [...installed];
      }

      async addItem(): Promise<void> {}
      async removeItem(item: string): Promise<void> {
        removed.push(item);
        installed.splice(installed.indexOf(item), 1);
      }
    }

    const resource = new class extends Resource<StatefulEmptyConfig> {
      getSettings(): ResourceSettings<StatefulEmptyConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Linux],
          parameterSettings: { formulae: { stateful: new PackagesParameter(), destroyItems: true } },
          destroy: { mode: 'itemsOnly' },
        }
      }

      async refresh(): Promise<Partial<StatefulEmptyConfig> | null> { return {}; }
      async create(): Promise<void> {}
      async destroy(): Promise<void> { destroyed = true; }
    };

    const controller = new ResourceController(resource);
    expect(controller.parsedSettings.destroyItemsOnly).to.be.true;

    const plan = await controller.plan({ type: 'type' }, null, { formulae: ['curl'] }, true);
    expect(plan.changeSet.operation).to.eq(ResourceOperation.MODIFY);
    expect(plan.changeSet.parameterChanges).toMatchObject([
      { name: 'formulae', operation: ParameterOperation.REMOVE, previousValue: ['curl'] },
    ]);

    await controller.apply(plan);
    expect(removed).toEqual(['curl']);
    expect(destroyed).to.be.false;

    // Same as Plugin.apply's validation plan for stateful plans (desired / previous values)
    const validation = await controller.plan({ type: 'type' }, plan.desiredConfig, plan.currentConfig, plan.isStateful, 'validationPlan');
    expect(validation.requiresChanges()).to.be.false;

    // Nothing declared (codify destroy type): nothing to remove
    const empty = await controller.plan({ type: 'type' }, null, {}, true);
    expect(empty.changeSet.operation).to.eq(ResourceOperation.NOOP);
  })

  it('The validation plan of an item removal still catches an item that was not removed', async () => {
    class StuckParameter extends ArrayStatefulParameter<StatefulEmptyConfig, string> {
      async refresh(): Promise<string[] | null> { return ['curl', 'git']; }
      async addItem(): Promise<void> {}
      async removeItem(): Promise<void> {} // Silently fails
    }

    const resource = new class extends Resource<StatefulEmptyConfig> {
      getSettings(): ResourceSettings<StatefulEmptyConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Linux],
          parameterSettings: { formulae: { stateful: new StuckParameter(), destroyItems: true } },
          destroy: { mode: 'itemsOnly' },
        }
      }

      async refresh(): Promise<Partial<StatefulEmptyConfig> | null> { return {}; }
      async create(): Promise<void> {}
      async destroy(): Promise<void> {}
    };

    const controller = new ResourceController(resource);
    const plan = await controller.plan({ type: 'type' }, null, { formulae: ['curl'] }, true);
    await controller.apply(plan);

    const validation = await controller.plan({ type: 'type' }, plan.desiredConfig, plan.currentConfig, plan.isStateful, 'validationPlan');
    expect(validation.requiresChanges()).to.be.true;
  })

  it('Destroys the items of plain array parameters with modify (destroyItemsOnly)', async () => {
    const modified: unknown[] = [];

    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<any> {
        return {
          id: 'type',
          operatingSystems: [OS.Linux],
          parameterSettings: { install: { type: 'array', canModify: true, destroyItems: true } },
          destroy: { mode: 'itemsOnly' },
        }
      }

      async refresh(): Promise<Partial<any> | null> {
        return { install: ['requests', 'flask', 'django'] };
      }

      async modify(pc: any): Promise<void> {
        modified.push(pc);
      }
    }

    const controller = new ResourceController(resource);
    const plan = await controller.plan({ type: 'type' }, null, { install: ['flask'] } as any, true);
    expect(plan.changeSet.operation).to.eq(ResourceOperation.MODIFY);

    await controller.apply(plan);
    expect(modified).toMatchObject([{ name: 'install', previousValue: ['flask'] }]);
  })

  it('Rejects destroyItems on parameters that are not arrays', () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<any> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: { propA: { type: 'string', destroyItems: true } },
        }
      }
    }

    expect(() => new ResourceController(resource)).toThrow(/destroyItems is only valid on array parameters/);
  })

  it('Rejects destroy mode itemsOnly without item parameters', () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          destroy: { mode: 'itemsOnly' },
        }
      }
    }

    expect(() => new ResourceController(resource)).toThrow(/itemsOnly' needs at least one parameter marked destroyItems/);
  })

  it('Does not plan a CREATE when an existing resource has only empty stateful parameters', async () => {
    const resource = new class extends Resource<StatefulEmptyConfig> {
      getSettings(): ResourceSettings<StatefulEmptyConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            formulae: { stateful: new EmptyArrayParameter(), order: 1 },
            casks: { stateful: new EmptyArrayParameter(), order: 2 },
            skipAlreadyInstalledCasks: { type: 'boolean', default: true, setting: true },
          },
        }
      }

      // The resource itself exists, with nothing of its own to track.
      async refresh(): Promise<Partial<StatefulEmptyConfig> | null> {
        return {};
      }

      async create(): Promise<void> {}
      async destroy(): Promise<void> {}
    };

    const controller = new ResourceController(resource);
    const desired: Partial<StatefulEmptyConfig> = { formulae: [], casks: [] };

    const plan = await controller.plan({ type: 'type' }, desired, desired, false, 'validationPlan');

    expect(plan.changeSet.operation).toBe(ResourceOperation.NOOP);
    expect(plan.requiresChanges()).to.be.false;
  })

  it('Still treats an absent non-stateful parameter set as no current parameters', async () => {
    const resource = new class extends Resource<StatefulEmptyConfig> {
      getSettings(): ResourceSettings<StatefulEmptyConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            formulae: { stateful: new EmptyArrayParameter(), order: 1 },
          },
        }
      }

      // The resource's own parameter refreshes to an empty array -> resource is absent.
      async refresh(): Promise<Partial<StatefulEmptyConfig> | null> {
        return { declarations: [] } as Partial<StatefulEmptyConfig>;
      }

      async create(): Promise<void> {}
      async destroy(): Promise<void> {}
    };

    const controller = new ResourceController(resource);
    const desired: Partial<StatefulEmptyConfig> = { declarations: ['a'], formulae: [] };

    const plan = await controller.plan({ type: 'type' }, desired, null, false);

    expect(plan.changeSet.operation).toBe(ResourceOperation.CREATE);
  })
})

interface StatefulEmptyConfig extends StringIndexedObject {
  formulae?: string[];
  casks?: string[];
  declarations?: string[];
  skipAlreadyInstalledCasks?: boolean;
}

class EmptyArrayParameter extends ArrayStatefulParameter<StatefulEmptyConfig, string> {
  async refresh(): Promise<string[] | null> {
    return [];
  }

  async addItem(): Promise<void> {}
  async removeItem(): Promise<void> {}
}

function createTestResource() {
  return new class extends TestResource {
    getSettings(): ResourceSettings<TestConfig> {
      return {
        id: 'type',
        operatingSystems: [OS.Darwin],
        parameterSettings: {
          propA: {
            default: 'defaultA'
          }
        }
      }
    }
  };
}
