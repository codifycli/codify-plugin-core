import { nanoid } from 'nanoid';

import { killProcessTree } from '../utils/windows.js';

/** Plugin → CLI, no reply: `{ id, command, cwd?, acceptsInput, canStop }` */
export const COMMAND_STARTED_MESSAGE_CMD = 'command_started';
/** Plugin → CLI, no reply: `{ id, exitCode }` */
export const COMMAND_FINISHED_MESSAGE_CMD = 'command_finished';
/** CLI → plugin: `{ id, data }`, keystrokes the user typed while attached to the command */
export const COMMAND_INPUT_MESSAGE_CMD = 'commandInput';
/** CLI → plugin: `{ id }`, the user asked to stop the command */
export const COMMAND_STOP_MESSAGE_CMD = 'commandStop';

export interface RunningCommandHandle {
  /** Writes to the command's stdin. Leave out when the command has no stdin */
  write?(data: string): void;
  /** Stops the command. Leave out when it can't be stopped on its own */
  stop?(): void;
}

/**
 * Commands the plugin is running. The CLI is told when each one starts and finishes: it prints `Running command: ...`
 * and names the command when a resource apply is slow. While a command runs, the user can type into it or stop it
 * from the CLI (commandInput / commandStop).
 *
 * The output of commands is written to stdout and is not tied to these events (it goes through another pipe, so the
 * order between the two is not guaranteed).
 */
class RunningCommandRegistry {
  private readonly commands = new Map<string, RunningCommandHandle>();

  started(command: string, options: { cwd?: string } = {}, handle: RunningCommandHandle = {}): string {
    const id = nanoid(8);
    this.commands.set(id, handle);
    send(COMMAND_STARTED_MESSAGE_CMD, {
      acceptsInput: Boolean(handle.write),
      canStop: Boolean(handle.stop),
      command,
      cwd: options.cwd,
      id,
    });

    return id;
  }

  finished(id: string, exitCode: number): void {
    if (this.commands.delete(id)) {
      send(COMMAND_FINISHED_MESSAGE_CMD, { exitCode, id });
    }
  }

  write(id: string, data: string): void {
    this.commands.get(id)?.write?.(data);
  }

  stop(id: string): void {
    this.commands.get(id)?.stop?.();
  }
}

export const RunningCommands = new RunningCommandRegistry();

/**
 * Stops a command running in a pty like Ctrl+C would (SIGINT to its foreground process group), then hangs up and
 * kills it if it is still running.
 */
export function stopPtyCommand(pty: { kill(signal?: string): void; write(data: string): void }, hasExited: () => boolean): void {
  pty.write('\u0003');

  setTimeout(() => {
    if (!hasExited()) pty.kill('SIGHUP');
  }, 2000).unref();

  setTimeout(() => {
    if (!hasExited()) pty.kill('SIGKILL');
  }, 5000).unref();
}

/**
 * Windows: Ctrl+C through ConPTY (a CTRL_C_EVENT for the console's programs), then kills the process tree
 * (`taskkill /T /F`): there are no signals or process groups to hang up.
 */
export function stopWindowsPtyCommand(pty: { pid: number; write(data: string): void }, hasExited: () => boolean): void {
  pty.write('\u0003');

  setTimeout(() => {
    if (!hasExited()) killProcessTree(pty.pid);
  }, 2000).unref();
}

function send(cmd: string, data: Record<string, unknown>): void {
  if (typeof process.send !== 'function' || !process.connected) {
    return;
  }

  try {
    process.send({ cmd, data, requestId: '' });
  } catch {
    // The channel closed (the CLI is exiting)
  }
}
