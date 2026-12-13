import { OS, StringIndexedObject } from '@codifycli/schemas';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { ArrayStatefulParameter } from '../stateful-parameter/stateful-parameter.js';
import { suggestPaths } from '../utils/path-suggestions.js';
import { Resource } from './resource.js';
import { ResourceController } from './resource-controller.js';
import { ParameterSetting, ResourceSettings } from './resource-settings.js';
import { rankByQuery } from './suggestions.js';

interface ToolConfig extends StringIndexedObject {
  directory?: string;
  global?: string;
  keyFile?: string;
  nodeVersions?: string[];
  other?: string;
  version?: string;
}

class NodeVersions extends ArrayStatefulParameter<ToolConfig, string> {
  getSettings(): ParameterSetting {
    return { itemType: 'version', lts: async () => '24.11.1', latest: async () => '25.2.1' };
  }

  async refresh(): Promise<string[]> { return ['20.11.1', '22.12.0']; }
  async addItem(): Promise<void> {}
  async removeItem(): Promise<void> {}
}

function controller(extra: Partial<ResourceSettings<ToolConfig>['parameterSettings']> = {}) {
  return new ResourceController(new class extends Resource<ToolConfig> {
    getSettings(): ResourceSettings<ToolConfig> {
      return {
        id: 'tool',
        operatingSystems: [OS.Darwin, OS.Linux],
        parameterSettings: {
          directory: { type: 'directory' },
          keyFile: { type: 'file' },
          nodeVersions: { stateful: new NodeVersions() },
          version: { type: 'version' },
          ...extra,
        },
      };
    }

    async refresh(): Promise<null> { return null; }
    async create(): Promise<void> {}
    async destroy(): Promise<void> {}
  });
}

function tree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codify-suggest-'));
  fs.mkdirSync(path.join(root, 'projects'));
  fs.mkdirSync(path.join(root, 'private'));
  fs.mkdirSync(path.join(root, '.ssh'));
  fs.writeFileSync(path.join(root, 'profile.txt'), '');
  fs.writeFileSync(path.join(root, '.ssh', 'id_ed25519'), '');
  return root;
}

describe('Suggestions', () => {
  it('suggests folders, then files, under what is typed', async () => {
    const root = tree();
    expect(await suggestPaths(`${root}/pr`, { files: false })).to.deep.eq([`${root}/private/`, `${root}/projects/`]);
    expect(await suggestPaths(`${root}/pr`, { files: true })).to.deep.eq([`${root}/private/`, `${root}/projects/`, `${root}/profile.txt`]);
    expect(await suggestPaths(`${root}/`, { files: false })).to.deep.eq([`${root}/private/`, `${root}/projects/`]);
  });

  it('shows hidden entries only once the name starts with a dot, and keeps ~', async () => {
    const root = tree();
    expect(await suggestPaths(`${root}/.s`, { files: true })).to.deep.eq([`${root}/.ssh/`]);
    expect(await suggestPaths(`${root}/.ssh/`, { files: true })).to.deep.eq([`${root}/.ssh/id_ed25519`]);
    expect((await suggestPaths('~/', { files: false })).every((p) => p.startsWith('~/'))).to.be.true;
    expect(await suggestPaths('/does/not/exist/', { files: true })).to.deep.eq([]);
  });

  it('gives directory and file parameters path suggestions', async () => {
    const root = tree();
    expect(await controller().suggest('directory', `${root}/pro`)).to.deep.eq([`${root}/projects/`]);
    expect(await controller().suggest('keyFile', `${root}/.ssh/`)).to.deep.eq([`${root}/.ssh/id_ed25519`]);
  });

  it('suggests installed versions, the other version parameters and the keywords for version parameters', async () => {
    expect(await controller().suggest('nodeVersions', '', { version: '20' }))
      .to.deep.eq(['20.11.1', '22.12.0', '20', 'latest', 'lts', 'current']);
    expect(await controller().suggest('nodeVersions', '2', { version: '20' })).to.deep.eq(['20.11.1', '22.12.0', '20']);
    expect(await controller().suggest('version', '', { nodeVersions: ['20', 'lts'] })).to.deep.eq(['20', 'lts', 'latest', 'current']);
  });

  it('uses the resource\'s own suggest, and never throws', async () => {
    const own = controller({ other: { suggest: async (query, parameters) => [`${query}-${parameters.version}`] } });
    expect(await own.suggest('other', 'a', { version: '1' })).to.deep.eq(['a-1']);

    const failing = controller({ other: { suggest: async () => { throw new Error('offline'); } } });
    expect(await failing.suggest('other', '')).to.deep.eq([]);
    expect(await controller().suggest('missing', '')).to.deep.eq([]);
  });

  it('ranks values starting with the query first', () => {
    expect(rankByQuery(['20.1', '1.20', '20.1', 'lts'], '20')).to.deep.eq(['20.1', '1.20']);
  });

  it('compares and expands file parameters like directories', async () => {
    const c = controller();
    const plan = await c.plan({ type: 'tool' }, { keyFile: '~/.ssh/id_ed25519' }, null, false);
    expect(plan.desiredConfig?.keyFile).to.eq(path.join(os.homedir(), '.ssh/id_ed25519'));
  });
});
