import { OS, ResourceOs } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import { requiresByOs, requiresOn } from './requires.js';

describe('requires', () => {
  it('applies a list on every OS', () => {
    expect(requiresOn(['mise'], ResourceOs.LINUX)).toEqual(['mise']);
    expect(requiresByOs(['mise'], [OS.Darwin, OS.Linux])).toEqual({ macOS: ['mise'], linux: ['mise'] });
  });

  it('picks the list of an OS', () => {
    const requires = { macOS: ['homebrew'], linux: ['curl'] };
    expect(requiresOn(requires, ResourceOs.MACOS)).toEqual(['homebrew']);
    expect(requiresOn(requires, ResourceOs.LINUX)).toEqual(['curl']);
    expect(requiresOn(requires, ResourceOs.WINDOWS)).toEqual([]);
    expect(requiresOn(undefined, ResourceOs.MACOS)).toEqual([]);
  });

  it('keeps only the OSes the resource supports, and leaves out empty lists', () => {
    expect(requiresByOs({ macOS: ['homebrew'], linux: ['curl'] }, [OS.Linux])).toEqual({ linux: ['curl'] });
    expect(requiresByOs(['mise'], undefined)).toEqual({});
    expect(requiresByOs({ macOS: ['homebrew'] }, [OS.Darwin, OS.Linux])).toEqual({ macOS: ['homebrew'] });
    expect(requiresByOs(undefined, [OS.Darwin])).toEqual({});
  });
});
