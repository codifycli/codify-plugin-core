import { OS, StringIndexedObject } from '@codifycli/schemas';
import { beforeEach, describe, expect, it } from 'vitest';

import { resourceDefinition } from '../plugin/describe.js';
import { Plugin } from '../plugin/plugin.js';
import { ArrayStatefulParameter } from '../stateful-parameter/stateful-parameter.js';
import { Resource } from './resource.js';
import { ParameterSetting, ResourceSettings } from './resource-settings.js';
import { currentVersion, declaredCovers, InstalledRuntime, RuntimeProvider, RuntimeResource } from './runtime-resource.js';

interface ManagerConfig extends StringIndexedObject {
  global?: string;
  nodeVersions?: string[];
  tool?: string;
  versions?: string[];
}

// What each fake manager has installed: null when the manager itself isn't installed
let installed: Record<string, null | string[]> = {};
let onPath: InstalledRuntime | null = null;

class InstalledVersions extends ArrayStatefulParameter<ManagerConfig, string> {
  constructor(private manager: string) {
    super();
  }

  getSettings(): ParameterSetting {
    return { itemType: 'version' };
  }

  async refresh(): Promise<null | string[]> {
    return installed[this.manager] ?? null;
  }

  async addItem(): Promise<void> {}
  async removeItem(): Promise<void> {}
}

class Manager extends Resource<ManagerConfig> {
  constructor(private id: string, private versionsKey: 'nodeVersions' | 'versions', private operatingSystems = [OS.Darwin, OS.Linux]) {
    super();
  }

  getSettings(): ResourceSettings<ManagerConfig> {
    return {
      id: this.id,
      operatingSystems: this.operatingSystems,
      parameterSettings: {
        [this.versionsKey]: { stateful: new InstalledVersions(this.id) },
        ...(this.versionsKey === 'nodeVersions' ? { global: { type: 'version', canModify: true } } : {}),
      },
    } as ResourceSettings<ManagerConfig>;
  }

  async refresh(parameters: Partial<ManagerConfig>): Promise<null | Partial<ManagerConfig>> {
    if (installed[this.id] === null || installed[this.id] === undefined) {
      return null;
    }

    return {
      ...(parameters.global ? { global: parameters.global } : {}),
      ...(parameters.tool ? { tool: parameters.tool } : {}),
    };
  }

  async create(): Promise<void> {}
  async destroy(): Promise<void> {}
}

interface NodeConfig extends StringIndexedObject {
  version?: string;
}

class Node extends RuntimeResource<NodeConfig> {
  getSettings(): ResourceSettings<NodeConfig> {
    return {
      id: 'node',
      operatingSystems: [OS.Darwin, OS.Linux],
      parameterSettings: { version: { type: 'version' } },
    };
  }

  runtimeProviders(): RuntimeProvider[] {
    return [
      { type: 'nvm', versions: 'nodeVersions', default: 'global' },
      { type: 'fnm', versions: 'nodeVersions', default: 'global' },
      {
        type: 'mise-tool',
        versions: 'versions',
        parameters: { tool: 'node' },
        accepts: (version) => !version.startsWith('>'),
        onlyWhenDeclared: true,
      },
    ];
  }

  defaultProvider(): string {
    return 'nvm';
  }

  async probe(): Promise<InstalledRuntime | null> {
    return onPath;
  }
}

function plugin(): Plugin {
  return Plugin.create('test', [
    new Node(),
    new Manager('nvm', 'nodeVersions'),
    new Manager('fnm', 'nodeVersions'),
    new Manager('mise-tool', 'versions'),
  ]);
}

async function resolve(parameters: Record<string, unknown>, options: { declared?: any[], intent?: 'apply' | 'destroy' } = {}) {
  return plugin().resolve({
    resource: { core: { type: 'node' }, parameters },
    intent: options.intent ?? 'apply',
    declared: options.declared ?? [],
  });
}

describe('RuntimeResource', () => {
  beforeEach(() => {
    installed = {};
    onPath = null;
  });

  it('is satisfied by the runtime on PATH, whatever installed it', async () => {
    onPath = { version: '24.1.0', path: '/opt/homebrew/bin/node' };

    const result = await resolve({ version: '>=22' });
    expect(result.satisfied).toEqual([{ item: 'node', by: '24.1.0 (/opt/homebrew/bin/node)' }]);
    expect(result.resources).toEqual([]);
  });

  it('uses the default provider when nothing is installed', async () => {
    const result = await resolve({ version: '22' });
    expect(result.satisfied).toEqual([]);
    expect(result.resources).toEqual([{
      core: { type: 'nvm' },
      parameters: { nodeVersions: ['22'], global: 'current' },
      reason: 'node isn\'t installed. nvm is the default',
    }]);
  });

  it('uses an installed provider before the default', async () => {
    installed = { fnm: ['20.11.1'] };

    const result = await resolve({ version: '>=22' });
    expect(result.resources).toEqual([{
      core: { type: 'fnm' },
      parameters: { nodeVersions: ['>=22'], global: 'current' },
      reason: 'fnm is installed',
    }]);
  });

  it('installs nothing when a provider already has the version, and says when it isn\'t on PATH', async () => {
    installed = { fnm: ['24.1.0'] };
    onPath = { version: '20.11.1' };

    const result = await resolve({ version: '>=22' });
    expect(result.satisfied).toEqual([{ item: 'node', by: '>=22 (fnm)' }]);
    expect(result.resources).toEqual([]);
    expect(result.notes).toEqual(['node >=22 is installed with fnm, but node on PATH is 20.11.1.']);
  });

  it('checks a provider used only when declared, without installing with it', async () => {
    installed = { 'mise-tool': ['lts'] };
    expect((await resolve({ version: 'lts' })).satisfied).toEqual([{ item: 'node', by: 'lts (mise-tool)' }]);

    installed = { 'mise-tool': ['20'] };
    expect((await resolve({ version: '22' })).resources).toEqual([{
      core: { type: 'nvm' },
      parameters: { nodeVersions: ['22'], global: 'current' },
      reason: 'node isn\'t installed. nvm is the default',
    }]);
  });

  it('skips a provider that doesn\'t accept the version', async () => {
    const result = await resolve({ version: '>=22' }, {
      declared: [{ core: { type: 'mise-tool' }, parameters: { tool: 'node', versions: ['20'] } }],
    });
    expect(result.resources[0].core.type).toBe('nvm');
  });

  it('adds the version to a declared provider and leaves its default to the user', async () => {
    installed = { nvm: ['20.11.1'] };

    const result = await resolve({ version: '>=22' }, {
      declared: [{ core: { type: 'nvm' }, parameters: { nodeVersions: ['20'], global: '20' } }],
    });
    expect(result.resources).toEqual([{
      core: { type: 'nvm' },
      parameters: { nodeVersions: ['>=22'] },
      reason: 'nvm is in your config',
    }]);
    expect(result.notes).toEqual(['node >=22 is added to your nvm config, which keeps 20 as the default.']);
  });

  it('adds nothing to a declared provider that covers the version', async () => {
    const result = await resolve({ version: '>=22' }, {
      declared: [{ core: { type: 'mise-tool', name: 'node' }, parameters: { tool: 'node', versions: ['22.12'] } }],
    });
    expect(result.resources).toEqual([{
      core: { type: 'mise-tool', name: 'node' },
      parameters: { tool: 'node' },
      reason: '>=22 is in your mise-tool config',
    }]);
  });

  it('ignores a declared mise-tool of another tool', async () => {
    const result = await resolve({ version: '22' }, {
      declared: [{ core: { type: 'mise-tool' }, parameters: { tool: 'python', versions: ['3.12'] } }],
    });
    expect(result.resources[0].core.type).toBe('nvm');
  });

  it('skips the runtime on PATH for rolling keywords', async () => {
    onPath = { version: '24.1.0' };
    installed = { nvm: [] };

    const result = await resolve({ version: 'lts' });
    expect(result.satisfied).toEqual([]);
    expect(result.resources[0].core.type).toBe('nvm');
  });

  it('resolves a destroy to every provider that has the version', async () => {
    installed = { fnm: ['22.12.0'], nvm: ['20.11.1'], 'mise-tool': ['22'] };

    const result = await resolve({ version: '22' }, { intent: 'destroy' });
    expect(result.resources).toEqual([
      { core: { type: 'fnm' }, parameters: { nodeVersions: ['22'] }, reason: '22 is installed with fnm' },
      { core: { type: 'mise-tool' }, parameters: { tool: 'node', versions: ['22'] }, reason: '22 is installed with mise-tool' },
    ]);
  });

  it('leaves a runtime no provider installed alone on destroy', async () => {
    onPath = { version: '22.12.0', path: '/usr/bin/node' };

    const result = await resolve({ version: '22' }, { intent: 'destroy' });
    expect(result.resources).toEqual([]);
    expect(result.notes).toEqual(['node 22.12.0 (/usr/bin/node) wasn\'t installed with nvm, fnm, mise-tool and is left alone.']);
  });

  it('describes itself as virtual with its providers', () => {
    const controller = plugin().resourceControllers.get('node')!;
    const definition = resourceDefinition(controller);
    expect(definition).toMatchObject({ type: 'node', virtual: true, providers: ['nvm', 'fnm', 'mise-tool'] });
    expect(definition.import).toBeUndefined();
  });

  it('imports and refreshes the runtime on PATH', async () => {
    onPath = { version: '24.1.0', path: '/opt/homebrew/bin/node' };
    installed = { nvm: ['20.11.1'] };
    const importNode = async (parameters: Record<string, unknown>) =>
      (await plugin().import({ core: { type: 'node' }, parameters })).result.map((r) => r.parameters);

    expect(await importNode({})).toEqual([{ version: '24.1.0' }]);
    // A refresh writes the version you run now, keeping the declared wording when it still fits
    expect(await importNode({ version: '20' })).toEqual([{ version: '24' }]);
    expect(await importNode({ version: '>=20' })).toEqual([{ version: '>=20' }]);
    expect(await importNode({ version: 'lts' })).toEqual([{ version: 'lts' }]);

    onPath = null;
    expect(await importNode({ version: '20' })).toEqual([]);
  });

  it('asks to update Codify when it is planned', async () => {
    await expect(plugin().plan({ core: { type: 'node' }, desired: { version: '22' }, isStateful: false }))
      .rejects.toThrow(/Update Codify/);
  });

  it('only accepts providers of the same plugin', () => {
    expect(() => Plugin.create('test', [new Node(), new Manager('nvm', 'nodeVersions')])).toThrow(/fnm/);
  });

  it('can\'t resolve a resource that isn\'t virtual', async () => {
    await expect(plugin().resolve({ resource: { core: { type: 'nvm' }, parameters: {} }, intent: 'apply', declared: [] }))
      .rejects.toThrow(/not a virtual resource/);
  });
});

describe('currentVersion', () => {
  it('keeps the declared wording while it fits, else writes the installed version with as many parts', () => {
    expect(currentVersion(undefined, '24.1.0')).toBe('24.1.0');
    expect(currentVersion('24', '24.1.0')).toBe('24');
    expect(currentVersion('current', '24.1.0')).toBe('current');
    expect(currentVersion('latest', '24.1.0')).toBe('latest');
    expect(currentVersion('20', '24.1.0')).toBe('24');
    expect(currentVersion('20.11', '24.1.0')).toBe('24.1');
    expect(currentVersion('^20', '24.1.0')).toBe('24.1.0');
  });
});

describe('declaredCovers', () => {
  it('matches the same wording, current and releases inside a range', () => {
    expect(declaredCovers(['lts'], 'lts')).toBe(true);
    expect(declaredCovers(['20'], 'current')).toBe(true);
    expect(declaredCovers(['22.12'], '>=22')).toBe(true);
    expect(declaredCovers(['22.12.0'], '22')).toBe(true);
  });

  it('doesn\'t match other releases or keywords', () => {
    expect(declaredCovers(['20'], '>=22')).toBe(false);
    expect(declaredCovers(['lts'], '>=22')).toBe(false);
    expect(declaredCovers(['22'], 'lts')).toBe(false);
    expect(declaredCovers([], 'current')).toBe(false);
  });
});
