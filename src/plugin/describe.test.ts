import { OS, StringIndexedObject } from '@codifycli/schemas';
import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';

import { Resource } from '../resource/resource.js';
import { ResourceSettings } from '../resource/resource-settings.js';
import { describeResources } from './describe.js';

class BrewTool extends Resource<StringIndexedObject> {
  getSettings(): ResourceSettings<StringIndexedObject> {
    return {
      id: 'brew-tool',
      operatingSystems: [OS.Darwin, OS.Linux],
      dependencies: ['other'],
      requires: { macOS: ['homebrew'], linux: ['curl'] },
      import: { disabled: true },
    };
  }

  async refresh() {
    return null;
  }

  async create() {}

  async destroy() {}
}

describe('describeResources', () => {
  it('keeps requires for every OS and the definition and info the CLI gets', () => {
    const [description] = describeResources('test', [new BrewTool()]);

    expect(description.requires).toEqual({ macOS: ['homebrew'], linux: ['curl'] });
    expect(description.definition).toMatchObject({ type: 'brew-tool', dependencies: ['other'], import: { disabled: true } });
    expect(description.info).toMatchObject({ plugin: 'test', type: 'brew-tool', operatingSystems: [OS.Darwin, OS.Linux] });
  });

  it('gives the CLI the requires of the OS it runs on', () => {
    vi.spyOn(os, 'type').mockReturnValue('Linux');
    try {
      const [description] = describeResources('test', [new BrewTool()]);
      expect(description.definition.requires).toEqual(['curl']);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('gives the CLI the requires of every OS in the definition', () => {
    vi.spyOn(os, 'type').mockReturnValue('Windows_NT');
    try {
      const [description] = describeResources('test', [new BrewTool()]);
      expect(description.definition.requires).toEqual([]);
      expect(description.definition.requiresByOs).toEqual({ macOS: ['homebrew'], linux: ['curl'] });
    } finally {
      vi.restoreAllMocks();
    }
  });
});
