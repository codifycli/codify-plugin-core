import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

import { ApplyNotes } from '../common/apply-notes.js';
import { CodifyCliSender } from '../messages/sender.js';
import { Utils } from './index.js';
import { buildPathDeclaration } from './shell-escape.js';
import {
  addToPathList,
  getPowerShellProfiles,
  isWindows,
  powerShellRunsProfiles,
  readUserPath,
  removeFromPathList,
  writeUserPath
} from './windows.js';

const SPACE_REGEX = /^\s*$/

export class FileUtils {
  static async downloadFile(url: string, destination: string): Promise<void> {
    Utils.log(`Downloading file from ${url} to ${destination}`);
    const { body } = await fetch(url)

    const dirname = path.dirname(destination);
    if (!await fs.stat(dirname).then((s) => s.isDirectory()).catch(() => false)) {
      await fs.mkdir(dirname, { recursive: true });
    }

    const ws = fsSync.createWriteStream(destination)
    // Different type definitions here for readable stream (NodeJS vs DOM). Small hack to fix that
    await finished(Readable.fromWeb(body as never).pipe(ws));

    Utils.log(`Finished downloading to ${destination}`);
  }

  static async addToShellRc(line: string): Promise<void> {
    if (isWindows()) {
      return FileUtils.addToPowerShellProfiles([line]);
    }

    await FileUtils.createShellRcIfNotExists();

    const lineToInsert = addLeadingSpacer(
      addTrailingSpacer(line)
    );

    await fs.appendFile(Utils.getPrimaryShellRc(), lineToInsert)
    CodifyCliSender.sendApplyNote(ApplyNotes.sourceShellRc());

    function addLeadingSpacer(line: string): string {
      return line.startsWith('\n')
        ? line
        : '\n' + line;
    }

    function addTrailingSpacer(line: string): string {
      return line.endsWith('\n')
        ? line
        : line + '\n';
    }
  }

  static async addAllToShellRc(lines: string[]): Promise<void> {
    if (isWindows()) {
      return FileUtils.addToPowerShellProfiles(lines);
    }

    await FileUtils.createShellRcIfNotExists();

    const formattedLines = '\n' + lines.join('\n') + '\n';
    const shellRc = Utils.getPrimaryShellRc();

    Utils.log(`Adding to ${path.basename(shellRc)}:
${lines.join('\n')}`)

    await fs.appendFile(shellRc, formattedLines)
    CodifyCliSender.sendApplyNote(ApplyNotes.sourceShellRc());
  }

  /**
   * This method adds a directory path to the shell rc file if it doesn't already exist.
   *
   * @param value - The directory path to add.
   * @param prepend - Whether to prepend the path to the existing PATH variable.
   */
  static async addPathToShellRc(value: string, prepend: boolean): Promise<void> {
    if (isWindows()) {
      return FileUtils.addToUserPath(value, prepend);
    }

    // Validate before anything else: the value ends up in the user's shell startup file.
    const declaration = buildPathDeclaration(value, prepend);

    await FileUtils.createShellRcIfNotExists();

    if (await Utils.isDirectoryOnPath(value)) {
      return;
    }

    const shellRc = Utils.getPrimaryShellRc();
    Utils.log(`Saving path: ${value} to ${shellRc}`);

    await fs.appendFile(shellRc, `\n${declaration}`, { encoding: 'utf8' });

    CodifyCliSender.sendApplyNote(ApplyNotes.sourceShellRc());
  }

  /**
   * Removes a directory added by addPathToShellRc: its PATH declarations from the shell rc file, or on Windows the
   * entry of the user's Path.
   */
  static async removePathFromShellRc(value: string): Promise<void> {
    if (isWindows()) {
      return FileUtils.removeFromUserPath(value);
    }

    const shellRc = Utils.getPrimaryShellRc();
    if (!await FileUtils.fileExists(shellRc)) {
      return;
    }

    await FileUtils.removeLineFromFile(shellRc, buildPathDeclaration(value, true));
    await FileUtils.removeLineFromFile(shellRc, buildPathDeclaration(value, false));
  }

  /**
   * Windows: adds lines to the profile of every installed PowerShell (5.1, and 7 when pwsh is installed), the one
   * every host loads (CurrentUserAllHosts). Its folder is created when missing.
   */
  static async addToPowerShellProfiles(lines: string[]): Promise<void> {
    const profiles = await getPowerShellProfiles();
    for (const profile of profiles) {
      await fs.mkdir(path.dirname(profile), { recursive: true });
      const existing = await fs.readFile(profile, 'utf8').catch(() => '');
      const separator = existing === '' || existing.endsWith('\n') ? '' : '\r\n';
      await fs.appendFile(profile, separator + lines.join('\r\n') + '\r\n', 'utf8');
      Utils.log(`Adding to ${profile}:\n${lines.join('\n')}`);
    }

    CodifyCliSender.sendApplyNote(ApplyNotes.NEW_POWERSHELL_REQUIRED);
    if (!await powerShellRunsProfiles()) {
      CodifyCliSender.sendApplyNote(ApplyNotes.POWERSHELL_PROFILES_DISABLED);
    }
  }

  /**
   * Windows: adds a folder to the user's Path in the registry (`HKCU\Environment`) and tells running programs. Same
   * `prepend` semantics as addPathToShellRc: true puts it last.
   */
  static async addToUserPath(value: string, prepend: boolean): Promise<void> {
    const updated = addToPathList(await readUserPath(), value, prepend);
    if (updated === null) {
      return;
    }

    Utils.log(`Adding ${value} to the user's Path`);
    await writeUserPath(updated);
    CodifyCliSender.sendApplyNote(ApplyNotes.NEW_SHELL_REQUIRED);
  }

  /** Windows: removes a folder from the user's Path in the registry. */
  static async removeFromUserPath(value: string): Promise<void> {
    const updated = removeFromPathList(await readUserPath(), value);
    if (updated === null) {
      return;
    }

    Utils.log(`Removing ${value} from the user's Path`);
    await writeUserPath(updated);
    CodifyCliSender.sendApplyNote(ApplyNotes.NEW_SHELL_REQUIRED);
  }

  static async removeFromFile(filePath: string, search: string): Promise<void> {
    const contents = await fs.readFile(filePath, 'utf8');
    const newContents = contents.replaceAll(search, '');

    await fs.writeFile(filePath, newContents, 'utf8');
  }

  static async removeLineFromFile(filePath: string, search: RegExp | string): Promise<void> {
    const file = await fs.readFile(filePath, 'utf8')
    const lines = file.split('\n');

    let searchRegex;
    let searchString;

    if (typeof search === 'object') {
      const startRegex = /^([\t ]*)?/;
      const endRegex = /([\t ]*)?/;

      // Augment regex with spaces criteria to make sure this function is not deleting lines that are comments or has other content.
      searchRegex = search
        ? new RegExp(
          startRegex.source + search.source + endRegex.source,
          search.flags
        )
        : search;
    }

    if (typeof search === 'string') {
      searchString = search;
    }

    for (let counter = lines.length; counter >= 0; counter--) {
      if (!lines[counter]) {
        continue;
      }

      if (searchString && lines[counter].includes(searchString)) {
        lines.splice(counter, 1);
        continue;
      }

      if (searchRegex && lines[counter].search(searchRegex) !== -1) {
        lines.splice(counter, 1);
      }
    }

    await fs.writeFile(filePath, lines.join('\n'));
    Utils.log(`Removed line: ${search} from ${filePath}`)
  }

  static async removeLineFromShellRc(search: RegExp | string): Promise<void> {
    if (isWindows()) {
      return FileUtils.removeAllLinesFromShellRc([search]);
    }

    return FileUtils.removeLineFromFile(Utils.getPrimaryShellRc(), search);
  }

  static async removeAllLinesFromShellRc(searches: Array<RegExp | string>): Promise<void> {
    // Windows: every PowerShell profile that exists
    const files = isWindows()
      ? (await Promise.all((await getPowerShellProfiles()).map(async (p) => (await FileUtils.fileExists(p)) ? p : null)))
        .filter((p): p is string => p !== null)
      : [Utils.getPrimaryShellRc()];

    for (const file of files) {
      for (const search of searches) {
        await FileUtils.removeLineFromFile(file, search);
      }
    }
  }

  // Append the string to the end of a file ensuring at least 1 lines of space between.
  // Ex result:
  // something something;
  //
  // newline;
  static appendToFileWithSpacing(file: string, textToInsert: string): string {
    const lines = file.trimEnd().split(/\n/);
    if (lines.length === 0) {
      return textToInsert;
    }

    const endingNewLines = FileUtils.calculateEndingNewLines(lines);
    const numNewLines = endingNewLines === -1
      ? 0
      : Math.max(0, 2 - endingNewLines);
    return lines.join('\n') + '\n'.repeat(numNewLines) + textToInsert
  }

  static async dirExists(path: string): Promise<boolean> {
    let stat;
    try {
      stat = await fs.stat(path);
      return stat.isDirectory();
    } catch {
      return false;
    }
  }

  static async fileExists(path: string): Promise<boolean> {
    let stat;
    try {
      stat = await fs.stat(path);
      return stat.isFile();
    } catch {
      return false;
    }
  }

  static async exists(path: string): Promise<boolean> {
    try {
      await fs.stat(path);
      return true;
    } catch {
      return false;
    }
  }

  static async checkDirExistsOrThrowIfFile(path: string): Promise<boolean> {
    let stat;
    try {
      stat = await fs.stat(path);
    } catch {
      return false;
    }

    if (stat.isDirectory()) {
      return true;
    }

    throw new Error(`Directory ${path} already exists and is a file`);
  }

  static async createDirIfNotExists(path: string): Promise<void> {
    if (!fsSync.existsSync(path)) {
      await fs.mkdir(path, { recursive: true });
    }
  }

  // This is overly complicated but it can be used to insert into any
  // position in the future
  private static calculateEndingNewLines(lines: string[]): number {
    let counter = 0;
    while (true) {
      const line = lines.at(-counter - 1);

      if (!line) {
        return -1
      }

      if (!SPACE_REGEX.test(line)) {
        return counter;
      }

      counter++;

      // Short circuit here because we don't need to check over 2;
      if (counter > 2) {
        return counter;
      }
    }
  }

  static async createShellRcIfNotExists(): Promise<void> {
    const shellRc = Utils.getPrimaryShellRc();
    if (!await FileUtils.fileExists(shellRc)) {
      // The PowerShell profile's folder (Documents\WindowsPowerShell) doesn't exist until something creates it
      if (isWindows()) {
        await fs.mkdir(path.dirname(shellRc), { recursive: true });
      }

      await fs.writeFile(shellRc, '', 'utf8');
    }
  }
}
