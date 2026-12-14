# @codifycli/plugin-core

[![npm version](https://img.shields.io/npm/v/@codifycli/plugin-core.svg)](https://www.npmjs.com/package/@codifycli/plugin-core)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg)](https://opensource.org/licenses/ISC)

The framework for writing [Codify](https://codifycli.com) plugins. A plugin is a set of resources, and each resource tells Codify how to find, install, change and remove one tool or setting.

```sh
npm install @codifycli/plugin-core @codifycli/schemas
```

## A resource

```ts
import {
  CreatePlan, DestroyPlan, getPty, ModifyPlan, ParameterChange, Plugin, Resource, ResourceSettings, runPlugin, SpawnStatus, z,
} from '@codifycli/plugin-core';
import { OS } from '@codifycli/schemas';

const schema = z
  .object({ name: z.string().describe('Your git user.name.') })
  .describe('Sets the global git user.name.');
type Config = z.infer<typeof schema>;

class GitNameResource extends Resource<Config> {
  getSettings(): ResourceSettings<Config> {
    return {
      id: 'git-name',
      operatingSystems: [OS.Darwin, OS.Linux],
      schema,
      parameterSettings: { name: { canModify: true } },
    };
  }

  async refresh(): Promise<Partial<Config> | null> {
    const { status, data } = await getPty().spawnSafe('git config --global user.name');
    return status === SpawnStatus.ERROR ? null : { name: data.trim() };
  }

  async create(plan: CreatePlan<Config>) {
    await this.setName(plan.desiredConfig.name);
  }

  async modify(_change: ParameterChange<Config>, plan: ModifyPlan<Config>) {
    await this.setName(plan.desiredConfig.name);
  }

  async destroy(_plan: DestroyPlan<Config>) {
    await getPty().spawn('git config --global --unset user.name');
  }

  private async setName(name: string) {
    await getPty().spawn(`git config --global user.name ${JSON.stringify(name)}`);
  }
}

runPlugin(Plugin.create('my-plugin', [new GitNameResource()]));
```

On every plan, Codify calls `refresh` to read what's on the machine, compares it with the config, then calls `create`, `modify` or `destroy` to close the gap once the user approves.

## Learn more

- [Write a resource](https://codifycli.com/docs/developer-guide/write-a-resource): the lifecycle and the settings that matter
- [Write one with a coding agent](https://codifycli.com/docs/developer-guide/with-an-agent)
- [Testing](https://codifycli.com/docs/developer-guide/testing) and [using your plugin](https://codifycli.com/docs/developer-guide/use-your-plugin)
- The [default plugin](https://github.com/codifycli/default-plugin) has more than a hundred real resources to copy from

## Develop

```sh
npm install
npm test
```

## License

ISC
