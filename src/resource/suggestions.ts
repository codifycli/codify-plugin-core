import { suggestPaths } from '../utils/path-suggestions.js';
import { ParsedParameterSetting } from './parsed-parameter-setting.js';

/**
 * Suggestions for a parameter that has no `suggest` of its own:
 * - `directory` / `file` (or lists of them): the folders (and files) under what's typed
 * - version parameters: the versions installed (for stateful parameters, from their refresh), the values of the
 *   resource's other version parameters (`20` typed into nodeVersions for global), then the keywords
 */
export async function defaultSuggestions(
  name: string,
  setting: ParsedParameterSetting,
  query: string,
  parameters: Record<string, unknown>,
  allSettings: Record<string, ParsedParameterSetting>,
): Promise<string[]> {
  const type = setting.type === 'array' ? setting.itemType : setting.type;
  if (type === 'directory' || type === 'file') {
    return suggestPaths(query, { files: type === 'file' });
  }

  if (!setting.versions) {
    return [];
  }

  const installed = setting.stateful
    ? strings(await setting.stateful.refresh(null, parameters).catch(() => null))
    : [];

  const siblings = Object.entries(allSettings)
    .filter(([other, s]) => other !== name && s.versions)
    .flatMap(([other]) => strings(parameters[other]));

  const keywords = ['latest', ...(setting.versions.hasLts ? ['lts'] : []), 'current'];
  return rankByQuery([...installed, ...siblings, ...keywords], query);
}

/** De-duplicated, values starting with the query first, then values containing it. */
export function rankByQuery(values: string[], query: string): string[] {
  const unique = [...new Set(values.filter((v) => v.length > 0))];
  const q = query.toLowerCase();
  if (!q) {
    return unique;
  }

  const starts = unique.filter((v) => v.toLowerCase().startsWith(q));
  const contains = unique.filter((v) => !v.toLowerCase().startsWith(q) && v.toLowerCase().includes(q));
  return [...starts, ...contains];
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }

  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
