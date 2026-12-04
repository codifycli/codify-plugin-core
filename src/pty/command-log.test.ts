import { describe, expect, it } from 'vitest';

import { CommandLog } from './command-log.js';
import { SequentialPty } from './seqeuntial-pty.js';

describe('CommandLog', () => {
  it('Keeps lines as a terminal shows them (npm install)', () => {
    const log = new CommandLog(30);
    log.appendLine('Running command: npm install');
    // npm redraws its spinner with ESC [ 1 G and clears it with ESC [ 0 K, in chunks without newlines
    for (const chunk of [
      '\u001B[1G⠼', '\u001B[1G⠴', '\u001B[1G⠦', '\u001B[1G\u001B[0K\n',
      'added 337 packages, and audited 338 packages in 29s\n\n',
      '\u001B[1G\u001B[0K⠇', '\u001B[1G\u001B[0K\n', '78 packages are looking for funding\n',
      '  run `npm fund` for details\n', '\u001B[1G\u001B[0K⠇', '\u001B[1G\u001B[0K\n',
      'Downloading 10%\rDownloading 50%', '\rDownloading 100%\r\n', '\n\n\n', '\u001B[1G\u001B[0K⠇',
    ]) {
      log.append(chunk);
    }

    expect(log.getLines()).toEqual([
      'Running command: npm install',
      'added 337 packages, and audited 338 packages in 29s',
      '',
      '78 packages are looking for funding',
      '  run `npm fund` for details',
      'Downloading 100%',
    ]);
  });

  it('Includes the line in progress and keeps the last lines only', () => {
    const log = new CommandLog(3);
    log.append('one\ntwo\nthree\nfour\nContinue? [y/N] ');
    expect(log.getLines()).toEqual(['three', 'four', 'Continue? [y/N]']);

    // Our own lines end the line in progress
    log.appendLine('Running command: next');
    expect(log.getLines()).toEqual(['four', 'Continue? [y/N]', 'Running command: next']);
  });

  it('Is what a SequentialPty keeps for an apply', async () => {
    const pty = new SequentialPty();
    await pty.spawnSafe(String.raw`printf 'Downloading 10%%\rDownloading 100%%\nfirst\n\n\n|\r/\r\033[0Kdone\n'`);

    expect(pty.getLogs()).toEqual([
      expect.stringMatching(/^Running command: printf/),
      'Downloading 100%',
      'first',
      '',
      'done',
    ]);
  });
});
