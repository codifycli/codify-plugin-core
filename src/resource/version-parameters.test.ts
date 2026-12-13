import { OS, ResourceOperation, StringIndexedObject } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import { CreatePlan, DestroyPlan } from '../plan/plan-types.js';
import { ArrayStatefulParameter } from '../stateful-parameter/stateful-parameter.js';
import { Resource } from './resource.js';
import { ResourceController } from './resource-controller.js';
import { ParameterSetting, ResourceSettings } from './resource-settings.js';

interface ToolConfig extends StringIndexedObject {
  version?: string;
  versions?: string[];
}

const RELEASES = ['1.3.0', '1.9.0', '1.10.5', '2.0.0'];
const LTS = ['1.9.0'];

class VersionsParam extends ArrayStatefulParameter<ToolConfig, string> {
  constructor(private readonly installed: string[] | null) {
    super();
  }

  getSettings(): ParameterSetting {
    return {
      itemType: 'version',
      versions: { keywords: ['current', 'latest', 'lts'], releases: async () => RELEASES, ltsReleases: async () => LTS },
    };
  }

  async refresh(): Promise<null | string[]> {
    return this.installed;
  }

  async addItem(): Promise<void> {}
  async removeItem(): Promise<void> {}
}

function tool(installed: null | string, installedList: null | string[] = null, versions?: ParameterSetting['versions']) {
  return new class extends Resource<ToolConfig> {
    getSettings(): ResourceSettings<ToolConfig> {
      return {
        id: 'tool',
        operatingSystems: [OS.Darwin, OS.Linux],
        parameterSettings: {
          version: { type: 'version', canModify: true, versions: versions ?? { releases: async () => RELEASES } },
          versions: { stateful: new VersionsParam(installedList) },
        },
      };
    }

    async refresh(): Promise<Partial<ToolConfig> | null> {
      return installed === null ? null : { version: installed };
    }

    async create(_plan: CreatePlan<ToolConfig>): Promise<void> {}
    async destroy(_plan: DestroyPlan<ToolConfig>): Promise<void> {}
    async modify(): Promise<void> {}
  };
}

async function plan(resource: Resource<ToolConfig>, desired: Partial<ToolConfig>) {
  return new ResourceController(resource).plan({ type: 'tool' }, desired, null, false);
}

describe('Version parameters', () => {
  it('does nothing when the installed version fits a range or current', async () => {
    expect((await plan(tool('1.10.5'), { version: '>=1.4' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
    expect((await plan(tool('1.3.0'), { version: 'current' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
    expect((await plan(tool('1.10.5'), { version: '1.10' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
  });

  it('resolves what nothing installed fits, so the plan shows the release', async () => {
    const result = await plan(tool('1.3.0'), { version: '>=1.4' });
    expect(result.changeSet.operation).to.eq(ResourceOperation.MODIFY);
    expect(result.desiredConfig?.version).to.eq('2.0.0');

    const latest = await plan(tool('1.10.5'), { version: 'latest' });
    expect(latest.changeSet.operation).to.eq(ResourceOperation.MODIFY);
    expect(latest.desiredConfig?.version).to.eq('2.0.0');

    expect((await plan(tool('2.0.0'), { version: 'latest' })).changeSet.operation).to.eq(ResourceOperation.NOOP);
  });

  it('resolves versions when the resource is created', async () => {
    const result = await plan(tool(null), { version: 'current' });
    expect(result.changeSet.operation).to.eq(ResourceOperation.CREATE);
    expect(result.desiredConfig?.version).to.eq('2.0.0');
  });

  it('labels and resolves lists of versions', async () => {
    const satisfied = await plan(tool('1.10.5', ['1.3.0', '1.10.5']), { versions: ['>=1.4', 'current'] });
    expect(satisfied.changeSet.operation).to.eq(ResourceOperation.NOOP);

    const result = await plan(tool('1.10.5', ['1.3.0']), { versions: ['>=1.4', 'lts'] });
    expect(result.changeSet.operation).to.eq(ResourceOperation.MODIFY);
    // The range prefers the newest LTS inside it, so both entries resolve to 1.9.0
    expect(result.desiredConfig?.versions).to.deep.eq(['1.9.0']);
  });

  it('keeps the value as written when the resource has no releases', async () => {
    const result = await plan(tool('1.3.0', null, {}), { version: '>=1.4' });
    expect(result.changeSet.operation).to.eq(ResourceOperation.MODIFY);
    expect(result.desiredConfig?.version).to.eq('>=1.4');
  });

  it('fails the plan when no release fits', async () => {
    await expect(plan(tool('1.3.0'), { version: '>=3' })).rejects.toThrow('no release matches ">=3"');
  });

  it('imports the config wording when the system fits it, else the installed version', async () => {
    const controller = (r: Resource<ToolConfig>) => new ResourceController(r);

    expect((await controller(tool('1.10.5')).import({ type: 'tool' }, { version: '>=1.4' }))![0].parameters)
      .to.deep.include({ version: '>=1.4' });
    expect((await controller(tool('1.3.0')).import({ type: 'tool' }, { version: '>=1.4' }))![0].parameters)
      .to.deep.include({ version: '1.3.0' });
    expect((await controller(tool('1.3.0')).import({ type: 'tool' }, { version: 'current' }))![0].parameters)
      .to.deep.include({ version: 'current' });
    expect((await controller(tool('1.3.0')).import({ type: 'tool' }, {}))![0].parameters)
      .to.deep.include({ version: '1.3.0' });
  });

  it('rejects keywords and ranges the parameter does not accept', async () => {
    const controller = new ResourceController(tool('1.3.0', null, { keywords: ['latest'], ranges: false }));

    const keyword = await controller.validate({ type: 'tool' }, { version: 'lts' });
    expect(keyword.isValid).to.be.false;
    expect(keyword.customValidationErrorMessage).to.include('"lts" isn\'t supported here');

    const range = await controller.validate({ type: 'tool' }, { version: '>=1.4' });
    expect(range.isValid).to.be.false;

    expect((await controller.validate({ type: 'tool' }, { version: '1.10' })).isValid).to.be.true;
  });
});
