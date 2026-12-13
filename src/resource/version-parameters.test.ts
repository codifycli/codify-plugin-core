import { OS, ResourceOperation, StringIndexedObject } from '@codifycli/schemas';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

import { CreatePlan, DestroyPlan } from '../plan/plan-types.js';
import { ArrayStatefulParameter } from '../stateful-parameter/stateful-parameter.js';
import { Resource } from './resource.js';
import { ResourceController } from './resource-controller.js';
import { ParameterSetting, ResourceSettings, VersionHooks } from './resource-settings.js';

interface ToolConfig extends StringIndexedObject {
  version?: string;
  versions?: string[];
}

const RELEASES = ['1.3.0', '1.9.0', '1.10.5', '2.0.0', '2.1.0-rc1'];
const LTS = ['1.9.0'];

/** Counts hook calls, so tests can tell what was looked up. */
function hooks(overrides: Partial<VersionHooks> = {}) {
  const calls: string[] = [];
  const all: VersionHooks = {
    releases: async () => { calls.push('releases'); return { versions: RELEASES, lts: LTS }; },
    latest: async () => { calls.push('latest'); return '2.0.0'; },
    exists: async (v) => { calls.push(`exists:${v}`); return RELEASES.includes(v); },
    lts: true,
    ...overrides,
  };
  return { calls, hooks: all };
}

class VersionsParam extends ArrayStatefulParameter<ToolConfig, string> {
  added: string[] = [];

  constructor(private readonly installed: null | string[], private readonly versionHooks: VersionHooks) {
    super();
  }

  getSettings(): ParameterSetting {
    return { itemType: 'version', ...this.versionHooks };
  }

  async refresh(): Promise<null | string[]> {
    return this.installed;
  }

  async addItem(item: string): Promise<void> { this.added.push(item); }
  async removeItem(): Promise<void> {}
}

let resourceCounter = 0;

function tool(installed: null | string, versionHooks: VersionHooks, list?: VersionsParam) {
  // A new type per resource, so cached answers of one test don't leak into another
  const id = `tool-${++resourceCounter}`;
  const created: Array<Partial<ToolConfig>> = [];
  const resource = new class extends Resource<ToolConfig> {
    getSettings(): ResourceSettings<ToolConfig> {
      return {
        id,
        operatingSystems: [OS.Darwin, OS.Linux],
        parameterSettings: {
          version: { type: 'version', canModify: true, ...versionHooks },
          ...(list ? { versions: { stateful: list } } : {}),
        },
      };
    }

    async refresh(): Promise<Partial<ToolConfig> | null> {
      return installed === null ? null : { version: installed };
    }

    async create(plan: CreatePlan<ToolConfig>): Promise<void> { created.push(plan.desiredConfig); }
    async destroy(_plan: DestroyPlan<ToolConfig>): Promise<void> {}
    async modify(): Promise<void> {}
  };

  return { controller: new ResourceController(resource), created, id };
}

async function plan(t: ReturnType<typeof tool>, desired: Partial<ToolConfig>) {
  return t.controller.plan({ type: t.id }, desired, null, false);
}

beforeEach(() => {
  process.env.CODIFY_RELEASE_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'codify-releases-'));
});

describe('Version parameters', () => {
  it('looks nothing up when what is installed fits', async () => {
    const h = hooks();
    expect((await plan(tool('1.10.5', h.hooks), { version: '>=1.4' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
    expect((await plan(tool('1.3.0', h.hooks), { version: 'current' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
    expect((await plan(tool('1.10.5', h.hooks), { version: '1.10' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
    expect((await plan(tool('1.10.5', h.hooks), { version: '1.10.5' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
    expect(h.calls).to.deep.eq([]);
  });

  it('answers latest with the latest hook, not the full list', async () => {
    const h = hooks();
    expect((await plan(tool('2.0.0', h.hooks), { version: 'latest' })).changeSet.operation).to.eq(ResourceOperation.NOOP);

    const behind = await plan(tool('1.10.5', h.hooks), { version: 'latest' });
    expect(behind.desiredConfig?.version).to.eq('2.0.0');
    expect(h.calls).to.deep.eq(['latest', 'latest']);
  });

  it('works out latest from releases when there is no latest hook, ignoring pre-releases', async () => {
    const h = hooks({ latest: undefined });
    expect((await plan(tool('1.10.5', h.hooks), { version: 'latest' })).desiredConfig?.version).to.eq('2.0.0');
    expect(h.calls).to.deep.eq(['releases']);
  });

  it('keeps latest like current when nothing can say what the newest release is', async () => {
    const h = hooks({ latest: undefined, releases: undefined, lts: undefined });
    expect((await plan(tool('1.3.0', h.hooks), { version: 'latest' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
    expect((await plan(tool(null, h.hooks), { version: 'latest' })).desiredConfig?.version).to.eq('latest');
  });

  it('resolves ranges, partial versions and current from releases, preferring LTS', async () => {
    const h = hooks();
    expect((await plan(tool('1.3.0', h.hooks), { version: '>=1.4' })).desiredConfig?.version).to.eq('1.9.0');
    expect((await plan(tool('1.3.0', h.hooks), { version: '>=2' })).desiredConfig?.version).to.eq('2.0.0');
    expect((await plan(tool('1.3.0', h.hooks), { version: '1.10' })).desiredConfig?.version).to.eq('1.10.5');
    expect((await plan(tool(null, h.hooks), { version: 'current' })).desiredConfig?.version).to.eq('1.9.0');
    expect((await plan(tool(null, h.hooks), { version: 'lts' })).desiredConfig?.version).to.eq('1.9.0');
  });

  it('fails the plan for a release that does not exist, suggesting the closest one', async () => {
    const h = hooks();
    await expect(plan(tool('1.3.0', h.hooks), { version: '1.9.99' })).rejects.toThrow('"1.9.99" doesn\'t exist. The newest 1.9.x is 1.9.0.');
    await expect(plan(tool('1.3.0', h.hooks), { version: '>=3' })).rejects.toThrow('no release matches ">=3". The newest is 2.0.0.');
    expect(h.calls).to.include('exists:1.9.99');
  });

  it('checks an exact release with exists, and passes it through when nothing can check it', async () => {
    const h = hooks({ releases: undefined, lts: undefined });
    expect((await plan(tool('1.3.0', h.hooks), { version: '1.10.5' })).desiredConfig?.version).to.eq('1.10.5');
    expect(h.calls).to.deep.eq(['exists:1.10.5']);

    const none = hooks({ releases: undefined, lts: undefined, exists: undefined, latest: undefined });
    expect((await plan(tool('1.3.0', none.hooks), { version: '9.9.9' })).desiredConfig?.version).to.eq('9.9.9');
  });

  it('caches answers across plans, and a cached list answers every question', async () => {
    const h = hooks();
    const t = tool('1.3.0', h.hooks);
    await plan(t, { version: '>=1.4' });
    await plan(t, { version: '>=1.4' });
    await plan(t, { version: 'latest' });
    await plan(t, { version: '1.10.5' });
    expect(h.calls).to.deep.eq(['releases']);
  });

  it('leaves what it can not look up for the apply, and resolves it right before the resource gets it', async () => {
    let online = false;
    const h = hooks({
      releases: async () => {
        if (!online) throw new Error('nvm: command not found');
        return { versions: RELEASES, lts: LTS };
      },
      latest: undefined,
    });
    const list = new VersionsParam(null, h.hooks);
    const t = tool(null, h.hooks, list);

    const result = await plan(t, { version: '>=1.4', versions: ['lts'] });
    expect(result.desiredConfig).to.deep.include({ version: '>=1.4', versions: ['lts'] });

    online = true;
    await t.controller.apply(result);
    expect(t.created[0].version).to.eq('1.9.0');
    expect(list.added).to.deep.eq(['1.9.0']);
  });

  it('labels and resolves lists of versions', async () => {
    const h = hooks();
    const met = tool('1.10.5', h.hooks, new VersionsParam(['1.3.0', '1.10.5'], h.hooks));
    expect((await plan(met, { versions: ['>=1.4', 'current'] })).changeSet.operation).to.eq(ResourceOperation.NOOP);

    const unmet = tool('1.10.5', h.hooks, new VersionsParam(['1.3.0'], h.hooks));
    expect((await plan(unmet, { versions: ['>=2', 'lts'] })).desiredConfig?.versions).to.deep.eq(['2.0.0', '1.9.0']);
  });

  it('imports the config wording when the system fits it, else the installed version', async () => {
    const h = hooks();
    const imported = async (installed: string, parameters: Partial<ToolConfig>) => {
      const t = tool(installed, h.hooks);
      return (await t.controller.import({ type: t.id }, parameters))![0].parameters;
    };

    expect(await imported('1.10.5', { version: '>=1.4' })).to.deep.include({ version: '>=1.4' });
    expect(await imported('1.3.0', { version: '>=1.4' })).to.deep.include({ version: '1.3.0' });
    expect(await imported('1.3.0', { version: 'current' })).to.deep.include({ version: 'current' });
    expect(await imported('1.3.0', {})).to.deep.include({ version: '1.3.0' });
  });

  it('rejects lts when the tool has no LTS releases', async () => {
    const t = tool('1.3.0', hooks({ lts: undefined }).hooks);
    const result = await t.controller.validate({ type: t.id }, { version: 'lts' });
    expect(result.isValid).to.be.false;
    expect(result.customValidationErrorMessage).to.include('has no LTS releases');
    expect((await t.controller.validate({ type: t.id }, { version: '>=1.4' })).isValid).to.be.true;
  });

  it('refuses lts: true without releases when the resource is loaded', () => {
    expect(() => tool('1.3.0', { lts: true })).to.throw('lts: true reads the LTS releases from releases()');
  });
});
