import pty from 'node-pty';
import { nanoid } from 'nanoid';
import * as cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import stripAnsi from 'strip-ansi';

import { debugLog } from '../utils/debug.js';
import { Shell, Utils } from '../utils/index.js';
import { RunningCommands } from './running-commands.js';
import { IPty, SpawnError, SpawnOptions, SpawnResult } from './index.js';
import { PromiseQueue } from './promise-queue.js';

EventEmitter.defaultMaxListeners = 1000;

/**
 * The background pty is a specialized pty designed for speed. It can launch multiple tasks
 * in parallel by moving them to the background. It attaches unix FIFO pipes to each process
 * to listen to stdout and stderr. One limitation of the BackgroundPty is that the tasks run
 * without a tty (or even a stdin) attached so interactive commands will not work.
 */
export class BackgroundPty implements IPty {
  private historyIgnore = Utils.getShell() === Shell.ZSH ? { HISTORY_IGNORE: '*' } : { HISTIGNORE: '*' };
  // Add -l (login shell) only for GUI launches (e.g. the Codify desktop app),
  // detected via the absence of process.env.SHELL, so rc files sourced via
  // ~/.zshrc/~/.zprofile are picked up. On terminal/CI launches, avoid -l:
  // it sources ~/.profile/~/.bash_profile instead of ~/.bashrc on Linux,
  // hiding PATH exports written by FileUtils.addToShellRc().
  private basePty = pty.spawn(this.getDefaultShell(), Utils.needsLoginShell() ? ['-l', '-i'] : ['-i'], {
    // TERM_PROGRAM lets rc files skip what they shouldn't do for Codify (like the commands of the SequentialPty).
    // What they print on startup never reaches a command's output: commands write to their own FIFO.
    env: { ...process.env, ...this.historyIgnore, TERM_PROGRAM: 'codify' },
    cols: 10_000, // Set to a really large value to prevent wrapping
    name: nanoid(6),
    handleFlowControl: true
  });

  private promiseQueue = new PromiseQueue();
  private readonly initializing: Promise<void>;

  constructor() {
    this.initializing = this.initialize();
  }

  async spawn(cmd: string | string[], options?: SpawnOptions): Promise<SpawnResult> {
    const spawnResult = await this.spawnSafe(cmd, options);

    if (spawnResult.status !== 'success') {
      throw new SpawnError(Array.isArray(cmd) ? cmd.join(' ') : cmd, spawnResult.exitCode, spawnResult.data);
    }

    return spawnResult;
  }

  async spawnSafe(cmd: string | string[], options?: SpawnOptions): Promise<SpawnResult> {
    cmd = Array.isArray(cmd) ? cmd.join('\\\n') : cmd;

    // cid is command id
    const cid = nanoid(10);
    debugLog(cid);

    await new Promise((resolve) => {
      // 600 permissions means only the current user will be able to rw from the FIFO
      // Create in /tmp so it could be automatically cleaned up if the clean-up was missed
      const mkfifoSpawn = cp.spawn('mkfifo', ['-m', '600', `/tmp/${cid}`]);
      mkfifoSpawn.on('close', () => {
        resolve(null);
      })
    })

    let commandId: string | undefined;

    return new Promise<SpawnResult>((resolve) => {
      const cat = cp.spawn('cat', [`/tmp/${cid}`])

      let output = '';
      cat.stdout.on('data', (data) => {
        output += data.toString();

        if (output.includes('%%%done%%%"')) {
          const truncOutput = output.replace('%%%done%%%"\n', '');
          const [data, exit] = truncOutput.split('%%%');

          // Clean up trailing \n newline if it exists
          let strippedData = stripAnsi(data);
          if (strippedData.endsWith('\n')) {
            strippedData = strippedData.slice(0, -1);
          }

          if (commandId) {
            RunningCommands.finished(commandId, Number.parseInt(exit ?? 1, 10));
          }

          resolve(<SpawnResult>{
            status: Number.parseInt(exit ?? 1, 10) === 0 ? 'success' : 'error',
            exitCode: Number.parseInt(exit ?? 1, 10),
            data: strippedData,
          });
        } else {
          // All command output goes to stdout. The CLI decides what to show (verbose mode)
          process.stdout.write(data);
        }
      })

      this.promiseQueue.run(async () => new Promise((resolve) => {
        const cdCommand = options?.cwd ? `cd ${options.cwd}; ` : '';
        // Redirecting everything to the pipe and running in theb background avoids most if not all back-pressure problems
        // Done is used to denote the end of the command
        // Use the \\" at the end differentiate between command and response. \\" will evaluate to " in the terminal
        const command = ` ((${cdCommand}${cmd}; echo %%%$?%%%done%%%\\") > "/tmp/${cid}" 2>&1 &); echo %%%done%%%${cid}\\";`

        let output = '';
        const listener = this.basePty.onData((data: any) => {
          output += data;

          if (output.includes(`%%%done%%%${cid}"`)) {
            listener.dispose();
            resolve(null);
          }
        });

        // Runs in the background without a stdin, so it can't be typed into or stopped on its own
        commandId = RunningCommands.started(cmd, { cwd: options?.cwd });
        this.basePty.write(`${command}\r`);

      }));
    }).finally(async () => {
      await fs.rm(`/tmp/${cid}`);
    })
  }

  async kill(): Promise<{ exitCode: number, signal?: number | undefined }> {
    // Let the setup commands finish writing first. Killing the shell while they are still queued makes node-pty print
    // "Unhandled pty write error: EBADF" (ex: a refresh that only reads files finishes before the shell is set up).
    // Bounded in case the shell never answers.
    await Promise.race([
      this.initializing.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 3000).unref()),
    ]);

    return new Promise((resolve) => {
      this.basePty.onExit((status) => {
        resolve(status);
      })

      this.basePty.kill('SIGKILL')
    })
  }

  private async initialize() {
    // this.basePty.onData((data: string) => process.stdout.write(data));

    await this.promiseQueue.run(async () => {
      let outputBuffer = '';

      return new Promise(resolve => {
        this.basePty.write(' unset PS1;\n');
        this.basePty.write(' unset PS0;\n')
        // zsh autocorrect prompts (e.g. "zsh: correct 'config' to '.config' [nyae]?") will hang
        // the pty waiting for interactive input. Can't be disabled via env var; must unset the options explicitly.
        this.basePty.write(' unsetopt CORRECT CORRECT_ALL 2>/dev/null; true;\n')
        this.basePty.write(' echo setup complete\\"\n')

        const listener = this.basePty.onData((data: string) => {
          outputBuffer += data;
          if (outputBuffer.includes('setup complete"')) {
            listener.dispose();
            resolve(null);
          }
        })
      })
    })
  }

  private getDefaultShell(): string {
    return Utils.getDefaultShell();
  }
}
