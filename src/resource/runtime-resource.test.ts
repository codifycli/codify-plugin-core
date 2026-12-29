import { OS, StringIndexedObject } from '@codifycli/schemas';
import { beforeEach, describe, expect, it } from 'vitest';

import { resourceDefinition } from '../plugin/describe.js';
import { Plugin } from '../plugin/plugin.js';
import { ArrayStatefulParameter } from '../stateful-parameter/stateful-parameter.js';
import { Resource } from './resource.js';
import { ParameterSetting, ResourceSettings } from './resource-settings.js';
import { currentVersion, declaredCovers, InstalledRuntime, RuntimeProvider, RuntimeReleases, RuntimeResource } from './runtime-resource.js';

interface ManagerConfig extends StringIndexedObject {
  global?: string;
  nodeVersions?: string[];
  tool?: string;
  versions?: string[];
}

// What each fake manager has installed: null when the manager itself isn't installed
let installed: Record<string, null | string[]> = {};
let onPath: InstalledRuntime | null = null;
let releases: null | RuntimeReleases = null;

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

  protected override async releases(): Promise<null | RuntimeReleases> {
    if (!releases) {
      throw new Error('offline');
    }

    return releases;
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

// The test providers only support macOS and Linux
describe.skipIf(process.platform === 'win32')('RuntimeResource', () => {
  beforeEach(() => {
    installed = {};
    onPath = null;
    releases = null;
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
      reason: 'node 22 isn\'t installed. nvm is the default',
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
      reason: 'node 22 isn\'t installed. nvm is the default',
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

  it('is satisfied by the runtime on PATH when it is the release a rolling keyword points to', async () => {
    onPath = { version: '26.15.1', path: '~/.local/share/mise/installs/node/26.15.1/bin/node' };
    installed = { nvm: [] };
    releases = { latest: '26.15.1', lts: '24.12.0' };

    expect((await resolve({ version: 'latest' })).satisfied)
      .toEqual([{ item: 'node', by: '26.15.1 (~/.local/share/mise/installs/node/26.15.1/bin/node), the latest release' }]);
    // Not the lts release: installed with nvm
    expect((await resolve({ version: 'lts' })).resources[0].core.type).toBe('nvm');
  });

  it('is satisfied when any provider, even one used only when declared, has the release', async () => {
    onPath = { version: '24.1.0' };
    installed = { nvm: ['24.1.0'], 'mise-tool': ['26.15.1'] };
    releases = { latest: '26.15.1' };

    const result = await resolve({ version: 'latest' });
    expect(result.satisfied).toEqual([{ item: 'node', by: '26.15.1, the latest release (mise-tool)' }]);
    expect(result.resources).toEqual([]);
    expect(result.notes).toEqual(['node 26.15.1 (latest) is installed with mise-tool, but node on PATH is 24.1.0.']);
  });

  it('installs a rolling keyword when the newest release isn\'t installed', async () => {
    onPath = { version: '26.14.0' };
    installed = { nvm: ['26.14.0'] };
    releases = { latest: '26.15.1' };

    const result = await resolve({ version: 'latest' });
    expect(result.satisfied).toEqual([]);
    expect(result.resources[0].parameters).toMatchObject({ nodeVersions: ['latest'] });
  });

  it('resolves a destroy to every provider that has the version', async () => {
    installed = { fnm: ['22.12.0'], nvm: ['20.11.1'], 'mise-tool': ['22'] };

    const result = await resolve({ version: '22' }, { intent: 'destroy' });
    expect(result.resources).toEqual([
      { core: { type: 'fnm' }, parameters: { nodeVersions: ['22.12.0'] }, reason: '22.12.0 is installed with fnm' },
      { core: { type: 'mise-tool' }, parameters: { tool: 'node', versions: ['22'] }, reason: '22 is installed with mise-tool' },
    ]);
  });

  it('offers every installed version on destroy and selects the one the config matches', async () => {
    installed = { nvm: ['20.11.1', '26.1.0'], 'mise-tool': ['22'] };
    const p = plugin();
    const destroy = (parameters: Record<string, unknown>) =>
      p.resolve({ resource: { core: { type: 'node' }, parameters }, intent: 'destroy', declared: [] });

    // codify uninstall node: everything is offered, nothing is picked for the user
    const all = await destroy({});
    expect(all.resources).toEqual([]);
    expect(all.choices).toEqual([
      {
        resource: { core: { type: 'nvm' }, parameters: {} },
        parameter: 'nodeVersions',
        items: [{ value: '20.11.1', selected: false }, { value: '26.1.0', selected: false }],
      },
      {
        resource: { core: { type: 'mise-tool' }, parameters: { tool: 'node' } },
        parameter: 'versions',
        items: [{ value: '22', selected: false }],
      },
    ]);

    // current matches the newest version of every manager
    expect((await destroy({ version: 'current' })).resources.map((r) => r.parameters))
      .toEqual([{ nodeVersions: ['26.1.0'] }, { tool: 'node', versions: ['22'] }]);

    for (const [version, removed] of [['20', '20.11.1'], ['>=26', '26.1.0']] as const) {
      const { choices, resources } = await destroy({ version });
      expect(resources.map((r) => r.parameters)).toEqual([{ nodeVersions: [removed] }]);
      expect(choices![0].items.filter((i) => i.selected).map((i) => i.value)).toEqual([removed]);

      // What the CLI plans for it: an item removal (state: the item, desired: none)
      const plan = await p.plan({ core: { type: 'nvm' }, state: resources[0].parameters, desired: { nodeVersions: [] }, isStateful: true });
      expect(plan.operation).toBe('modify');
      expect(plan.parameters.find((c) => c.name === 'nodeVersions')).toMatchObject({ previousValue: [removed], newValue: null });
    }
  });

  it('names the runtime without "current" when any version will do', async () => {
    expect((await resolve({})).resources[0].reason).toBe('node isn\'t installed. nvm is the default');
    expect((await resolve({ version: '22' })).resources[0].reason).toBe('node 22 isn\'t installed. nvm is the default');
  });

  it('removes the release lts and latest point to, else the newest installed version', async () => {
    installed = { nvm: ['24.12.0', '26.15.1'] };
    const destroy = (parameters: Record<string, unknown>) =>
      plugin().resolve({ resource: { core: { type: 'node' }, parameters }, intent: 'destroy', declared: [] });

    releases = { latest: '26.15.1', lts: '24.12.0' };
    expect((await destroy({ version: 'lts' })).resources.map((r) => r.parameters)).toEqual([{ nodeVersions: ['24.12.0'] }]);
    expect((await destroy({ version: 'latest' })).resources.map((r) => r.parameters)).toEqual([{ nodeVersions: ['26.15.1'] }]);

    // Offline, or a newer release came out since: the newest one installed
    releases = null;
    expect((await destroy({ version: 'lts' })).resources.map((r) => r.parameters)).toEqual([{ nodeVersions: ['26.15.1'] }]);
  });

  it('lists a runtime on PATH that no provider has as unmanaged', async () => {
    installed = { nvm: ['26.1.0'] };
    onPath = { version: '20.11.1', path: '/usr/bin/node' };
    const result = await resolve({}, { intent: 'destroy' });
    expect(result.unmanaged).toEqual([{ label: '20.11.1 (/usr/bin/node)' }]);

    onPath = { version: '26.1.0', path: '/home/me/.nvm/versions/node/v26.1.0/bin/node' };
    expect((await resolve({}, { intent: 'destroy' })).unmanaged).toBeUndefined();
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

interface JdkConfig extends StringIndexedObject {
  distribution?: string;
  version?: string;
}

class Jdk extends RuntimeResource<JdkConfig> {
  getSettings(): ResourceSettings<JdkConfig> {
    return { id: 'jdk', operatingSystems: [OS.Darwin, OS.Linux] };
  }

  runtimeProviders(): RuntimeProvider[] {
    return [
      { type: 'mise-tool', versions: 'versions', parameters: { tool: 'java' }, version: (c) => `${c.distribution ?? 'temurin'}-${c.version}` },
      {
        type: 'nvm',
        versions: 'nodeVersions',
        accepts: (_v, c) => c.distribution === 'openjdk',
        matches: (c) => c.distribution === 'openjdk',
        onlyWhenDeclared: true,
      },
    ];
  }

  defaultProvider(): string {
    return 'mise-tool';
  }

  async probe(): Promise<InstalledRuntime | null> {
    return onPath;
  }

  protected override fits(config: Partial<JdkConfig>, installed: InstalledRuntime): boolean {
    return super.fits(config, installed) && (config.distribution ?? 'temurin') === installed.variant;
  }

  protected override describeWanted(config: Partial<JdkConfig>): string {
    return `${config.version} (${config.distribution ?? 'temurin'})`;
  }
}

describe.skipIf(process.platform === 'win32')('RuntimeResource with provider wording and a variant', () => {
  const jdk = () => Plugin.create('test', [new Jdk(), new Manager('mise-tool', 'versions'), new Manager('nvm', 'nodeVersions')]);
  const resolveJdk = (parameters: Record<string, unknown>, options: { declared?: any[], intent?: 'apply' | 'destroy' } = {}) =>
    jdk().resolve({ resource: { core: { type: 'jdk' }, parameters }, intent: options.intent ?? 'apply', declared: options.declared ?? [] });

  beforeEach(() => {
    installed = {};
    onPath = null;
  });

  it('checks the variant of the runtime on PATH', async () => {
    onPath = { version: '21.0.5', variant: 'zulu' };
    expect((await resolveJdk({ version: '21', distribution: 'zulu' })).satisfied).toEqual([{ item: 'jdk', by: '21.0.5' }]);

    const other = await resolveJdk({ version: '21' });
    expect(other.satisfied).toEqual([]);
    expect(other.resources).toEqual([{
      core: { type: 'mise-tool' },
      parameters: { tool: 'java', versions: ['temurin-21'] },
      reason: 'jdk 21 (temurin) isn\'t installed. mise-tool is the default',
    }]);
  });

  it('finds the provider\'s wording in its state and in a declared config', async () => {
    installed = { 'mise-tool': ['temurin-21'] };
    expect((await resolveJdk({ version: '21' })).satisfied).toEqual([{ item: 'jdk', by: '21 (temurin) (mise-tool)' }]);

    const declared = await resolveJdk({ version: '21' }, {
      declared: [{ core: { type: 'mise-tool' }, parameters: { tool: 'java', versions: ['temurin-21'] } }],
    });
    expect(declared.resources).toEqual([{ core: { type: 'mise-tool' }, parameters: { tool: 'java' }, reason: '21 (temurin) is in your mise-tool config' }]);

    const destroy = await resolveJdk({ version: '21' }, { intent: 'destroy' });
    expect(destroy.resources.map((r) => r.parameters)).toEqual([{ tool: 'java', versions: ['temurin-21'] }]);
  });

  it('doesn\'t count a declared provider whose installs can\'t match', async () => {
    const declared = [{ core: { type: 'nvm' }, parameters: { nodeVersions: ['21'] } }];
    expect((await resolveJdk({ version: '21' }, { declared })).resources[0].core.type).toBe('mise-tool');
    expect((await resolveJdk({ version: '21', distribution: 'openjdk' }, { declared })).resources)
      .toEqual([{ core: { type: 'nvm' }, parameters: {}, reason: '21 (openjdk) is in your nvm config' }]);
  });

  it('asks each provider whether it takes the whole config', async () => {
    const declared = [{ core: { type: 'nvm' }, parameters: { nodeVersions: ['17'] } }];
    expect((await resolveJdk({ version: '21' }, { declared })).resources[0].core.type).toBe('mise-tool');
    expect((await resolveJdk({ version: '21', distribution: 'openjdk' }, { declared })).resources)
      .toEqual([{ core: { type: 'nvm' }, parameters: { nodeVersions: ['21'] }, reason: 'nvm is in your config' }]);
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
