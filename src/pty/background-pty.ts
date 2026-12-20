import pty, { IPty as IPtyProcess } from 'node-pty';
import { nanoid } from 'nanoid';
import * as cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import stripAnsi from 'strip-ansi';

import { debugLog } from '../utils/debug.js';
import { Shell, Utils } from '../utils/index.js';
import { POWERSHELL, buildPowerShellScript, decodeClixml, isWindows, powerShellArgs } from '../utils/windows.js';
import { RunningCommands } from './running-commands.js';
import { IPty, SpawnError, SpawnOptions, SpawnResult } from './index.js';
import { ConcurrencyLimit, PromiseQueue } from './promise-queue.js';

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
  private readonly basePty: IPtyProcess | undefined;

  private promiseQueue = new PromiseQueue();
  private readonly initializing: Promise<void>;

  // Windows: no shared shell. Each command is its own PowerShell process (see spawnWindows)
  private readonly windowsSlots = new ConcurrencyLimit(8);

  constructor() {
    if (isWindows()) {
      this.initializing = Promise.resolve();
      return;
    }

    // Add -l (login shell) only for GUI launches (e.g. the Codify desktop app),
    // detected via the absence of process.env.SHELL, so rc files sourced via
    // ~/.zshrc/~/.zprofile are picked up. On terminal/CI launches, avoid -l:
    // it sources ~/.profile/~/.bash_profile instead of ~/.bashrc on Linux,
    // hiding PATH exports written by FileUtils.addToShellRc().
    this.basePty = pty.spawn(this.getDefaultShell(), Utils.needsLoginShell() ? ['-l', '-i'] : ['-i'], {
      // TERM_PROGRAM lets rc files skip what they shouldn't do for Codify (like the commands of the SequentialPty).
      // What they print on startup never reaches a command's output: commands write to their own FIFO.
      env: { ...process.env, ...this.historyIgnore, TERM_PROGRAM: 'codify' },
      cols: 10_000, // Set to a really large value to prevent wrapping
      name: nanoid(6),
      handleFlowControl: true
    });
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
    if (isWindows()) {
      return this.spawnWindows(Array.isArray(cmd) ? cmd.join(' ') : cmd, options);
    }

    cmd = Array.isArray(cmd) ? cmd.join('\\\n') : cmd;
    const basePty = this.basePty!;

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
        const listener = basePty.onData((data: any) => {
          output += data;

          if (output.includes(`%%%done%%%${cid}"`)) {
            listener.dispose();
            resolve(null);
          }
        });

        // Runs in the background without a stdin, so it can't be typed into or stopped on its own
        commandId = RunningCommands.started(cmd, { cwd: options?.cwd });
        basePty.write(`${command}\r`);

      }));
    }).finally(async () => {
      await fs.rm(`/tmp/${cid}`);
    })
  }

  /**
   * Windows has no mkfifo: each command runs as its own Windows PowerShell 5.1 process with pipes, in parallel (up to 8
   * at a time). Like the shell of the Unix BackgroundPty, which loads the rc files, the environment is reloaded from
   * the registry first, so tools installed earlier are found. No stdin: interactive commands don't work.
   */
  private async spawnWindows(cmd: string, options?: SpawnOptions): Promise<SpawnResult> {
    return this.windowsSlots.run(() => new Promise<SpawnResult>((resolve) => {
      const commandId = RunningCommands.started(cmd, { cwd: options?.cwd });
      let output = '';

      const child = cp.spawn(POWERSHELL, powerShellArgs(buildPowerShellScript(cmd, { reloadEnvironment: true })), {
        cwd: options?.cwd,
        env: { ...process.env, ...options?.env, TERM_PROGRAM: 'codify' } as NodeJS.ProcessEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const onData = (data: Buffer) => {
        const text = data.toString('utf8');
        output += text;
        // All command output goes to stdout. The CLI decides what to show (verbose mode)
        process.stdout.write(text);
      };

      child.stdout.on('data', onData);
      child.stderr.on('data', onData);

      const finish = (exitCode: number) => {
        RunningCommands.finished(commandId, exitCode);
        let data = stripAnsi(decodeClixml(output)).replaceAll('\r\n', '\n');
        if (data.endsWith('\n')) {
          data = data.slice(0, -1);
        }

        resolve({ status: exitCode === 0 ? 'success' : 'error', exitCode, data });
      };

      child.on('error', (error) => {
        output += error.message;
        finish(1);
      });
      child.on('close', (code) => finish(code ?? 1));
    }));
  }

  async kill(): Promise<{ exitCode: number, signal?: number | undefined }> {
    const { basePty } = this;
    if (!basePty) {
      return { exitCode: 0, signal: 0 };
    }

    // Let the setup commands finish writing first. Killing the shell while they are still queued makes node-pty print
    // "Unhandled pty write error: EBADF" (ex: a refresh that only reads files finishes before the shell is set up).
    // Bounded in case the shell never answers.
    await Promise.race([
      this.initializing.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 3000).unref()),
    ]);

    return new Promise((resolve) => {
      basePty.onExit((status) => {
        resolve(status);
      })

      basePty.kill('SIGKILL')
    })
  }

  private async initialize() {
    // this.basePty.onData((data: string) => process.stdout.write(data));

    const basePty = this.basePty!;
    await this.promiseQueue.run(async () => {
      let outputBuffer = '';

      return new Promise(resolve => {
        basePty.write(' unset PS1;\n');
        basePty.write(' unset PS0;\n')
        // zsh autocorrect prompts (e.g. "zsh: correct 'config' to '.config' [nyae]?") will hang
        // the pty waiting for interactive input. Can't be disabled via env var; must unset the options explicitly.
        basePty.write(' unsetopt CORRECT CORRECT_ALL 2>/dev/null; true;\n')
        basePty.write(' echo setup complete\\"\n')

        const listener = basePty.onData((data: string) => {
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
