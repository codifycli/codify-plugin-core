import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_SUGGESTIONS = 50;

/**
 * Folders (and files) on this machine that complete `query`, written the way the user started (`~/pro` →
 * `~/projects/`). Folders end with `/` so the user can keep going. Hidden entries only show up once the typed name
 * starts with a dot. Only names are read, never file contents.
 */
export async function suggestPaths(query: string, { files }: { files: boolean }): Promise<string[]> {
  const typed = query === '' ? '~/' : query;
  const expanded = typed === '~' || typed.startsWith('~/') ? path.join(os.homedir(), typed.slice(1)) : typed;
  const endsWithSeparator = typed.endsWith('/');

  const directory = endsWithSeparator ? expanded : path.dirname(expanded);
  const prefix = endsWithSeparator ? '' : path.basename(expanded);
  const shownDirectory = endsWithSeparator ? typed : typed.slice(0, typed.length - prefix.length);

  let entries: Array<{ isDirectory: () => boolean; name: string }>;
  try {
    entries = await fs.readdir(path.resolve(directory), { withFileTypes: true });
  } catch {
    return [];
  }

  const showHidden = prefix.startsWith('.');
  return entries
    .filter((e) => (showHidden || !e.name.startsWith('.')) && e.name.toLowerCase().startsWith(prefix.toLowerCase()))
    .filter((e) => files || e.isDirectory())
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, MAX_SUGGESTIONS)
    .map((e) => `${shownDirectory}${e.name}${e.isDirectory() ? '/' : ''}`);
}
