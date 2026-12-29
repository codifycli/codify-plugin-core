import { describe, expect, it } from 'vitest';
import { Plugin } from './plugin.js';
import { ApplyRequestData, OS, ParameterOperation, ResourceCategory, ResourceOperation, StringIndexedObject } from '@codifycli/schemas';
import { Resource } from '../resource/resource.js';
import { Plan } from '../plan/plan.js';
import { spy } from 'sinon';
import { ResourceSettings } from '../resource/resource-settings.js';
import { TestConfig, TestStatefulParameter } from '../utils/test-utils.test.js';
import { getPty } from '../pty/index.js';
import { z } from 'zod';

interface TestConfig extends StringIndexedObject {
  propA: string;
  propB: number;
  propC?: string;
}

class TestResource extends Resource<TestConfig> {
  getSettings(): ResourceSettings<TestConfig> {
    return {
      id: 'testResource',
      operatingSystems: [OS.Darwin],
    };
  }

  create(plan: Plan<TestConfig>): Promise<void> {
    return Promise.resolve(undefined);
  }

  destroy(plan: Plan<TestConfig>): Promise<void> {
    return Promise.resolve(undefined);
  }

  async refresh(): Promise<Partial<TestConfig> | null> {
    return {
      propA: 'a',
      propB: 10,
      propC: 'c',
    };
  }
}

describe('Plugin tests', () => {
  it('Can apply resource', async () => {
    const resource = spy(new class extends TestResource {
      async refresh(): Promise<Partial<TestConfig> | null> {
        return {
          propA: 'abc',
        }
      }
    })
    const plugin = Plugin.create('testPlugin', [resource as any])

    const plan: ApplyRequestData['plan'] = {
      operation: ResourceOperation.CREATE,
      resourceType: 'testResource',
      parameters: [
        { name: 'propA', operation: ParameterOperation.ADD, newValue: 'abc', previousValue: null },
      ],
      isStateful: false,
    };

    await plugin.apply({ plan });
    expect(resource.create.calledOnce).to.be.true;
  });

  it('Can destroy resource', async () => {
    const resource = spy(new class extends TestResource {
      async refresh(): Promise<Partial<TestConfig> | null> {
        return null;
      }
    });
    const testPlugin = Plugin.create('testPlugin', [resource as any])

    const plan: ApplyRequestData['plan'] = {
      operation: ResourceOperation.DESTROY,
      resourceType: 'testResource',
      parameters: [
        { name: 'propA', operation: ParameterOperation.REMOVE, newValue: null, previousValue: 'abc' },
      ],
      isStateful: true,
    };

    await testPlugin.apply({ plan })
    expect(resource.destroy.calledOnce).to.be.true;
  });

  it('Can re-create resource', async () => {
    const resource = spy(new class extends TestResource {
      async refresh(): Promise<Partial<TestConfig> | null> {
        return {
          propA: 'def',
        }
      }
    })
    const testPlugin = Plugin.create('testPlugin', [resource as any])

    const plan: ApplyRequestData['plan'] = {
      operation: ResourceOperation.RECREATE,
      resourceType: 'testResource',
      parameters: [
        { name: 'propA', operation: ParameterOperation.MODIFY, newValue: 'def', previousValue: 'abc' },
      ],
      isStateful: false,
    };

    await testPlugin.apply({ plan })
    expect(resource.destroy.calledOnce).to.be.true;
    expect(resource.create.calledOnce).to.be.true;
  });

  it('Can modify resource', async () => {
    const resource = spy(new class extends TestResource {
      async refresh(): Promise<Partial<TestConfig> | null> {
        return {
          propA: 'def',
        }
      }
    })
    const testPlugin = Plugin.create('testPlugin', [resource as any])

    const plan: ApplyRequestData['plan'] = {
      operation: ResourceOperation.MODIFY,
      resourceType: 'testResource',
      parameters: [
        { name: 'propA', operation: ParameterOperation.MODIFY, newValue: 'def', previousValue: 'abc' },
      ],
      isStateful: false,
    };

    await testPlugin.apply({ plan })
    expect(resource.modify.calledOnce).to.be.true;
  });

  it('Can get resource info', async () => {
    const schema = {
      '$schema': 'http://json-schema.org/draft-07/schema',
      '$id': 'https://www.codifycli.com/asdf-schema.json',
      'title': 'Asdf resource',
      'type': 'object',
      'properties': {
        'plugins': {
          'type': 'array',
          'description': 'Asdf plugins to install. See: https://github.com/asdf-community for a full list',
          'items': {
            'type': 'string'
          }
        }
      },
      'required': ['plugins'],
      'additionalProperties': false
    }


    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'typeId',
          operatingSystems: [OS.Darwin],
          schema,
        }
      }
    }
    const testPlugin = Plugin.create('testPlugin', [resource as any])

    const resourceInfo = await testPlugin.getResourceInfo({ type: 'typeId' })
    expect(resourceInfo.refreshInput).toMatchObject({
      requiredParameters: [
        'plugins'
      ]
    })
  })

  it('Can get resource info (zod schema)', async () => {
    const schema = z
      .object({
        plugins: z
          .array(z.string())
          .describe(
            'Asdf plugins to install. See: https://github.com/asdf-community for a full list'
          )
      })
      .strict()

    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'typeId',
          operatingSystems: [OS.Darwin],
          schema,
        }
      }
    }
    const testPlugin = Plugin.create('testPlugin', [resource as any])

    const resourceInfo = await testPlugin.getResourceInfo({ type: 'typeId' })
    expect(resourceInfo.refreshInput).toMatchObject({
      requiredParameters: [
        'plugins'
      ]
    })
  })

  it('Sends registry metadata with the resource info', async () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'typeId',
          operatingSystems: [OS.Darwin],
          registry: {
            category: ResourceCategory.LANGUAGES_RUNTIMES,
            keywords: ['node', 'version-manager'],
            homepage: 'https://github.com/nvm-sh/nvm',
            alternatives: ['fnm'],
            defaultConfig: { propA: 'a' },
          },
        }
      }
    }

    const testPlugin = Plugin.create('testPlugin', [resource as any]);
    const resourceInfo = await testPlugin.getResourceInfo({ type: 'typeId' })
    expect(resourceInfo.registry).toEqual({
      category: 'languages-runtimes',
      keywords: ['node', 'version-manager'],
      homepage: 'https://github.com/nvm-sh/nvm',
      alternatives: ['fnm'],
      defaultConfig: { propA: 'a' },
    })
  })

  it('Get resource info to default import to the one specified in the resource settings', async () => {
    const schema = {
      '$schema': 'http://json-schema.org/draft-07/schema',
      '$id': 'https://www.codifycli.com/asdf-schema.json',
      'title': 'Asdf resource',
      'type': 'object',
      'properties': {
        'plugins': {
          'type': 'array',
          'description': 'Asdf plugins to install. See: https://github.com/asdf-community for a full list',
          'items': {
            'type': 'string'
          }
        }
      },
      'required': ['plugins'],
      'additionalProperties': false
    }


    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'typeId',
          operatingSystems: [OS.Darwin],
          schema,
          refreshInput: {
            requiredParameters: []
          }
        }
      }
    }
    const testPlugin = Plugin.create('testPlugin', [resource as any])

    const resourceInfo = await testPlugin.getResourceInfo({ type: 'typeId' })
    expect(resourceInfo.refreshInput).toMatchObject({
      requiredParameters: []
    })
  })

  it('Fails an apply if the validation fails', async () => {
    const resource = spy(new class extends TestResource {
      async refresh(): Promise<Partial<TestConfig> | null> {
        return {
          propA: 'abc',
        }
      }
    })
    const testPlugin = Plugin.create('testPlugin', [resource as any])

    const plan: ApplyRequestData['plan'] = {
      operation: ResourceOperation.MODIFY,
      resourceType: 'testResource',
      parameters: [
        { name: 'propA', operation: ParameterOperation.MODIFY, newValue: 'def', previousValue: 'abc' },
      ],
      isStateful: false,
    };

    await expect(() => testPlugin.apply({ plan }))
      .rejects
      .toThrowError();
    expect(resource.modify.calledOnce).to.be.true;
  })

  it('Passes an item removal that took the last items, leaving no resource behind', async () => {
    interface ItemsConfig extends StringIndexedObject { items?: string[] }
    let items = ['java@21'];
    class Items extends Resource<ItemsConfig> {
      getSettings(): ResourceSettings<ItemsConfig> {
        return {
          id: 'items',
          operatingSystems: [OS.Darwin, OS.Linux],
          parameterSettings: { items: { type: 'array', canModify: true, destroyItems: true } },
        };
      }

      // Like mise-tool: without items, the resource doesn't exist
      async refresh(): Promise<Partial<ItemsConfig> | null> {
        return items.length > 0 ? { items } : null;
      }

      async modify(): Promise<void> {
        items = [];
      }

      async create(): Promise<void> {}
      async destroy(): Promise<void> {}
    }

    const testPlugin = Plugin.create('testPlugin', [new Items()]);
    const plan = await testPlugin.plan({ core: { type: 'items' }, state: { items: ['java@21'] }, desired: { items: [] }, isStateful: true });
    expect(plan.operation).toBe(ResourceOperation.MODIFY);

    await testPlugin.apply({ planId: plan.planId });
    expect(items).toEqual([]);
  })

  it('Allows the usage of pty in refresh (plan)', async () => {
    const resource = spy(new class extends TestResource {
      async refresh(): Promise<Partial<TestConfig> | null> {
        expect(getPty()).to.not.be.undefined;
        expect(getPty()).to.not.be.null;

        return null;
      }
    })

    const testPlugin = Plugin.create('testPlugin', [resource as any]);
    await testPlugin.plan({
      core: { type: 'testResource' },
      desired: {},
      state: undefined,
      isStateful: false,
    })

    expect(resource.refresh.calledOnce).to.be.true;
  });

  it('Allows the usage of pty in validation refresh (apply)', async () => {
    const resource = spy(new class extends TestResource {
      async refresh(): Promise<Partial<TestConfig> | null> {
        expect(getPty()).to.not.be.undefined;
        expect(getPty()).to.not.be.null;

        return {
          propA: 'abc'
        };
      }
    })

    const testPlugin = Plugin.create('testPlugin', [resource as any]);

    const plan: ApplyRequestData['plan'] = {
      operation: ResourceOperation.CREATE,
      resourceType: 'testResource',
      parameters: [
        { name: 'propA', operation: ParameterOperation.ADD, newValue: 'abc', previousValue: null },
      ],
      isStateful: false,
    };

    await testPlugin.apply({ plan })
    expect(resource.refresh.calledOnce).to.be.true;
  })

  it('Maintains types for validate', async () => {
    const resource = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'type',
          operatingSystems: [OS.Darwin],
          schema: {
            '$schema': 'http://json-schema.org/draft-07/schema',
            '$id': 'https://www.codifycli.com/ssh-config.json',
            'type': 'object',
            'properties': {
              'hosts': {
                'description': 'The host blocks inside of the ~/.ssh/config file. See http://man.openbsd.org/OpenBSD-current/man5/ssh_config.5 ',
                'type': 'array',
                'items': {
                  'type': 'object',
                  'description': 'The individual host blocks inside of the ~/.ssh/config file',
                  'properties': {
                    'UseKeychain': {
                      'type': 'boolean',
                      'description': 'A UseKeychain option was introduced in macOS Sierra allowing users to specify whether they would like for the passphrase to be stored in the keychain'
                    },
                  }
                }
              }
            }
          }
        }
      };
    }

    const plugin = Plugin.create('testPlugin', [resource as any]);
    const result = await plugin.validate({
      configs: [{
        core: { type: 'type' },
        parameters: {
          hosts: [{
            UseKeychain: true,
          }]
        }
      }]
    })

    console.log(result);
  })

  it('Returns allowMultiple for getResourceInfo', async () => {
    const resource = spy(new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          ...super.getSettings(),
          operatingSystems: [OS.Darwin],
          allowMultiple: {
            identifyingParameters: ['path', 'paths']
          }
        }
      }
    })

    const testPlugin = Plugin.create('testPlugin', [resource as any]);

    const resourceInfo = await testPlugin.getResourceInfo({
      type: 'testResource',
    })

    expect(resourceInfo.allowMultiple).to.be.true;
  })

  it('Can match resources together', async () => {
    const resource = spy(new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          ...super.getSettings(),
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            path: { type: 'directory' },
            paths: { type: 'array', itemType: 'directory' }
          },
          allowMultiple: {
            identifyingParameters: ['path', 'paths']
          }
        }
      }
    })

    const testPlugin = Plugin.create('testPlugin', [resource as any]);

    const { match } = await testPlugin.match({
      resource: {
        core: { type: 'testResource' },
        parameters: { path: '/my/path', propA: 'abc' },
      },
      array: [
        {
          core: { type: 'testResource' },
          parameters: { path: '/my/other/path', propA: 'abc' },
        },
        {
          core: { type: 'testResource' },
          parameters: { paths: ['/my/path'], propA: 'def' },
        },
        {
          core: { type: 'testResource' },
          parameters: { path: '/my/path', propA: 'hig' },
        },
      ]
    })
    expect(match).toMatchObject({
      core: { type: 'testResource' },
      parameters: { path: '/my/path', propA: 'hig' },
    })

    const match2 = await testPlugin.match({
      resource: {
        core: { type: 'testResource' },
        parameters: { path: '/my/path', propA: 'abc' },
      },
      array: []
    })

    expect(match2).toMatchObject({
      match: undefined,
    })
  })

  it('Can match resources together 2', { timeout: 3000000 }, async () => {
    const resource = spy(new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'ssh-config',
          operatingSystems: [OS.Darwin],
          parameterSettings: {
            hosts: { stateful: new TestStatefulParameter() }
          },
          refreshInput: {
            keys: ['hosts'],
            defaultValues: { hosts: [] },
            requiredParameters: []
          },
          dependencies: ['ssh-key'],
          allowMultiple: {
            matcher: (a, b) => a.hosts === b.hosts
          }
        }
      }
    })

    const testPlugin = Plugin.create('testPlugin', [resource as any]);

    const { match } = await testPlugin.match({
      resource: {
        core: { type: 'ssh-config' },
        parameters: { hosts: 'a' },
      },
      array: [
        {
          core: { type: 'ssh-config' },
          parameters: { hosts: 'b' },
        },
        {
          core: { type: 'ssh-config' },
          parameters: { hosts: 'a' },
        },
        {
          core: { type: 'ssh-config' },
          parameters: { hosts: 'c' },
        },
      ]
    })

    console.log(match)
  })

  it('Validates that a config correctly allows multiple of a config when allowMultiple is true', async () => {
    const resource = spy(new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'ssh-config',
          operatingSystems: [OS.Darwin],
          allowMultiple: true
        }
      }
    })

    const testPlugin = Plugin.create('testPlugin', [resource as any]);

    const validate1 = await testPlugin.validate({
      configs: [{ core: { type: 'ssh-config' }, parameters: { propA: 'a' } }, {
        core: { type: 'ssh-config' },
        parameters: { propB: 'b' }
      }]
    })

    expect(validate1.resourceValidations.every((r) => r.isValid)).to.be.true;
  })

  it('Validates that a config correctly dis-allows multiple of a config when allowMultiple is false', async () => {
    const resource = spy(new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'ssh-config',
          operatingSystems: [OS.Darwin],
        }
      }
    })

    const testPlugin = Plugin.create('testPlugin', [resource as any]);

    await expect(() => testPlugin.validate({
        configs: [{ core: { type: 'ssh-config' }, parameters: { propA: 'a' } }, {
          core: { type: 'ssh-config' },
          parameters: { propB: 'b' }
        }]
      })
    ).rejects.toThrowError();
  })

  describe('findInstances', () => {
    class MultipleResource extends TestResource {
      findAllCalls = 0;

      getSettings(): ResourceSettings<TestConfig> {
        return {
          id: 'testResource',
          operatingSystems: [OS.Darwin],
          import: {
            disabled: true,
          },
          allowMultiple: {
            identifyingParameters: ['propA'],
            findAllParameters: async () => {
              this.findAllCalls++;
              return [{ propA: 'a' }, { propA: 'b' }, { propA: 'missing' }];
            },
          },
        }
      }

      async refresh(parameters: Partial<TestConfig>): Promise<Partial<TestConfig> | null> {
        if (parameters.propA === 'missing') {
          return null;
        }

        return { propA: parameters.propA, propB: 10 };
      }
    }

    it('Finds every existing instance even if the resource prevents imports', async () => {
      const resource = new MultipleResource();
      const testPlugin = Plugin.create('testPlugin', [resource]);

      const result = await testPlugin.findInstances({ core: { type: 'testResource' } });

      expect(result.request).toMatchObject({ core: { type: 'testResource' } });
      expect(result.result).toEqual([
        { core: { type: 'testResource' }, parameters: { propA: 'a', propB: 10 } },
        { core: { type: 'testResource' }, parameters: { propA: 'b', propB: 10 } },
      ]);
      expect(resource.findAllCalls).to.eq(1);
    })

    it('Still prevents imports when import.disabled is set', async () => {
      const testPlugin = Plugin.create('testPlugin', [new MultipleResource()]);

      await expect(testPlugin.import({ core: { type: 'testResource' }, parameters: {}, autoSearchAll: true }))
        .rejects.toThrowError();
    })

    it('Import all uses the same discovery and only calls findAllParameters once', async () => {
      const resource = new class extends MultipleResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { ...super.getSettings(), import: undefined };
        }
      }
      const testPlugin = Plugin.create('testPlugin', [resource]);

      const result = await testPlugin.import({ core: { type: 'testResource' }, parameters: {}, autoSearchAll: true });

      expect(result.result.map((r) => r.parameters.propA)).toEqual(['a', 'b']);
      expect(resource.findAllCalls).to.eq(1);
    })

    it('Returns nothing if the resource can not discover instances', async () => {
      const singleton = Plugin.create('testPlugin', [new TestResource()]);
      expect((await singleton.findInstances({ core: { type: 'testResource' } })).result).toEqual([]);

      const noFindAll = Plugin.create('testPlugin', [new class extends TestResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { ...super.getSettings(), allowMultiple: { identifyingParameters: ['propA'] } };
        }
      }]);
      expect((await noFindAll.findInstances({ core: { type: 'testResource' } })).result).toEqual([]);
    })

    it('Errors for unknown resources', async () => {
      const testPlugin = Plugin.create('testPlugin', [new TestResource()]);
      await expect(testPlugin.findInstances({ core: { type: 'unknown' } })).rejects.toThrowError();
    })
  })

  describe('supersededBy', () => {
    const singular = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return { id: 'singular', operatingSystems: [OS.Darwin], import: { supersededBy: 'plural' } };
      }
    }

    const plural = new class extends TestResource {
      getSettings(): ResourceSettings<TestConfig> {
        return { id: 'plural', operatingSystems: [OS.Darwin] };
      }
    }

    it('Returns supersededBy in the resource definitions', async () => {
      const testPlugin = Plugin.create('testPlugin', [singular, plural]);
      const { resourceDefinitions } = await testPlugin.initialize({});

      expect(resourceDefinitions.find((d) => d.type === 'singular')?.import).toEqual({ disabled: undefined, supersededBy: 'plural' });
      expect(resourceDefinitions.find((d) => d.type === 'plural')?.import).to.be.undefined;
    })

    it('Errors if supersededBy is not another resource in the plugin', () => {
      expect(() => Plugin.create('testPlugin', [singular])).toThrowError(/supersededBy/);

      const self = new class extends TestResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { id: 'self', operatingSystems: [OS.Darwin], import: { supersededBy: 'self' } };
        }
      }
      expect(() => Plugin.create('testPlugin', [self])).toThrowError(/supersededBy/);
    })
  })
  describe('requires', () => {
    it('Returns requires in the resource definitions (empty when not set)', async () => {
      const needsBrew = new class extends TestResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { id: 'needs-brew', operatingSystems: [OS.Darwin], requires: ['homebrew'] };
        }
      }

      const standalone = new class extends TestResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { id: 'standalone', operatingSystems: [OS.Darwin] };
        }
      }

      const testPlugin = Plugin.create('testPlugin', [needsBrew, standalone]);
      const { resourceDefinitions } = await testPlugin.initialize({});

      expect((resourceDefinitions.find((d) => d.type === 'needs-brew') as any)?.requires).toEqual(['homebrew']);
      expect((resourceDefinitions.find((d) => d.type === 'standalone') as any)?.requires).toEqual([]);
    })
  })
  describe('destroy', () => {
    it('Returns the destroy mode and item parameters in the resource definitions (undefined when not set)', async () => {
      const manager = new class extends TestResource {
        getSettings(): ResourceSettings<any> {
          return {
            id: 'manager',
            operatingSystems: [OS.Darwin],
            parameterSettings: { propD: { type: 'array', destroyItems: true } },
          };
        }
      }

      const itemsOnly = new class extends TestResource {
        getSettings(): ResourceSettings<any> {
          return {
            id: 'items-only',
            operatingSystems: [OS.Darwin],
            parameterSettings: { propD: { type: 'array', destroyItems: true } },
            destroy: { mode: 'itemsOnly' },
          };
        }
      }

      const never = new class extends TestResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { id: 'never', operatingSystems: [OS.Darwin], destroy: { mode: 'never' } };
        }
      }

      const standalone = new class extends TestResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { id: 'standalone', operatingSystems: [OS.Darwin] };
        }
      }

      const testPlugin = Plugin.create('testPlugin', [manager, itemsOnly, never, standalone]);
      const { resourceDefinitions } = await testPlugin.initialize({});
      const definition = (type: string) => resourceDefinitions.find((d) => d.type === type);

      expect(definition('manager')?.destroy).toEqual({ mode: undefined, itemParameters: ['propD'] });
      expect(definition('items-only')?.destroy).toEqual({ mode: 'itemsOnly', itemParameters: ['propD'] });
      expect(definition('never')?.destroy).toEqual({ mode: 'never', itemParameters: undefined });
      expect(definition('standalone')?.destroy).toBeUndefined();
    })
  })

  describe('primary parameters', () => {
    it('Returns the primary parameters in the resource definitions (undefined when not set)', async () => {
      const manager = new class extends TestResource {
        getSettings(): ResourceSettings<any> {
          return {
            id: 'manager',
            operatingSystems: [OS.Darwin],
            schema: { type: 'object', properties: { propD: { type: 'array', items: { type: 'string' } } } },
            parameterSettings: { propD: { primary: true } },
          };
        }
      }

      const standalone = new class extends TestResource {
        getSettings(): ResourceSettings<TestConfig> {
          return { id: 'standalone', operatingSystems: [OS.Darwin] };
        }
      }

      const testPlugin = Plugin.create('testPlugin', [manager, standalone]);
      const { resourceDefinitions } = await testPlugin.initialize({});

      expect(resourceDefinitions.find((d) => d.type === 'manager')?.primaryParameters).toEqual(['propD']);
      expect(resourceDefinitions.find((d) => d.type === 'standalone')?.primaryParameters).toBeUndefined();
    })

    it('Rejects primary on required parameters', async () => {
      const invalid = new class extends TestResource {
        getSettings(): ResourceSettings<any> {
          return {
            id: 'invalid',
            operatingSystems: [OS.Darwin],
            schema: { type: 'object', properties: { propD: { type: 'string' } }, required: ['propD'] },
            parameterSettings: { propD: { primary: true } },
          };
        }
      }

      expect(() => Plugin.create('testPlugin', [invalid])).toThrow(/can't be marked primary: propD/);
    })

    it('Rejects primary on nested paths', async () => {
      const invalid = new class extends TestResource {
        getSettings(): ResourceSettings<any> {
          return {
            id: 'invalid',
            operatingSystems: [OS.Darwin],
            schema: {
              type: 'object',
              properties: { items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } } } } },
            },
            parameterSettings: { 'items[*].name': { primary: true } as any },
          };
        }
      }

      expect(() => Plugin.create('testPlugin', [invalid])).toThrow(/top level only settings: primary/);
    })
  })
});
