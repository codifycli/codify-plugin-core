import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** How long looked up releases are reused. A plan that needs them again within it makes no request. */
export const RELEASE_CACHE_TTL_MS = 60 * 60 * 1000;

interface Entry {
  at: number;
  value: unknown;
}

/**
 * Remembers the answers of version hooks (`latest`, `releases`, ...) on disk, one file per resource parameter, so
 * plans within the hour don't fetch them again. Answers are also shared within a run, so two lookups of the same
 * question make one request.
 *
 * The folder is `~/.codify/cache/releases`, or `CODIFY_RELEASE_CACHE_DIR`. Failed lookups are never stored.
 */
export class ReleaseCache {
  private static readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly key: string, private readonly ttlMs = RELEASE_CACHE_TTL_MS) {}

  static directory(): string {
    return process.env.CODIFY_RELEASE_CACHE_DIR ?? path.join(os.homedir(), '.codify', 'cache', 'releases');
  }

  /** A fresh stored answer to `question`, without looking anything up. */
  async peek<V>(question: string): Promise<V | undefined> {
    const entry = (await this.read())[question];
    return entry && Date.now() - entry.at < this.ttlMs ? entry.value as V : undefined;
  }

  /**
   * The answer to `question`: stored if fresh, else from `lookup` (then stored). When the lookup fails, a stale stored
   * answer, else null.
   */
  async get<V>(question: string, lookup: () => Promise<V>): Promise<V | null> {
    const fresh = await this.peek<V>(question);
    if (fresh !== undefined) {
      return fresh;
    }

    const id = `${this.key}\0${question}`;
    if (!ReleaseCache.inFlight.has(id)) {
      ReleaseCache.inFlight.set(id, (async () => {
        try {
          const value = await lookup();
          if (value !== null && value !== undefined) {
            await this.write(question, value);
          }

          return value ?? null;
        } catch {
          const stale = (await this.read())[question];
          return stale ? stale.value : null;
        } finally {
          ReleaseCache.inFlight.delete(id);
        }
      })());
    }

    return ReleaseCache.inFlight.get(id) as Promise<V | null>;
  }

  private file(): string {
    return path.join(ReleaseCache.directory(), `${this.key.replaceAll(/[^\w.-]/g, '_')}.json`);
  }

  private async read(): Promise<Record<string, Entry>> {
    try {
      return JSON.parse(await fs.readFile(this.file(), 'utf8'));
    } catch {
      return {};
    }
  }

  private async write(question: string, value: unknown): Promise<void> {
    try {
      const entries = await this.read();
      entries[question] = { at: Date.now(), value };
      await fs.mkdir(ReleaseCache.directory(), { recursive: true });

      // Written to a temporary file first: another plugin process may read it at the same time
      const temporary = `${this.file()}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(entries));
      await fs.rename(temporary, this.file());
    } catch {
      // A cache that can't be written only costs a lookup next time
    }
  }
}
