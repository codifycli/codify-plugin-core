import { StringDecoder } from 'node:string_decoder';

/** Plugin → CLI, no reply: `{ data }`, command output written to stdout (plugin-core >= 2.3.0) */
export const OUTPUT_MESSAGE_CMD = 'output';

let installed = false;

/**
 * Sends everything written to stdout (command output) to the CLI as IPC messages instead of the stdout pipe.
 *
 * Output and the plugin's other messages (command events, responses) then go through one ordered channel: the CLI
 * receives the output of a command before the response that follows it, so it can show the last lines of a failed
 * resource reliably. Each write is sent right away (holding output back would let a response overtake it).
 *
 * Code keeps writing with `process.stdout.write`. When there is no IPC channel (the plugin is run directly) or the
 * channel is closed (the CLI is exiting), the output goes to the real stdout.
 */
export function sendStdoutOverIpc(): () => void {
  if (installed || typeof process.send !== 'function') {
    return () => {};
  }

  installed = true;
  const write = process.stdout.write.bind(process.stdout);
  // Bytes can end in the middle of a character: keep the rest for the next chunk
  const decoder = new StringDecoder('utf8');

  process.stdout.write = ((chunk: Uint8Array | string, encoding?: ((error?: Error | null) => void) | BufferEncoding, callback?: (error?: Error | null) => void): boolean => {
    if (typeof encoding === 'function') {
      callback = encoding;
      encoding = undefined;
    }

    const data = typeof chunk === 'string'
      ? (encoding && encoding !== 'utf8' && encoding !== 'utf-8' ? Buffer.from(chunk, encoding).toString('utf8') : chunk)
      : decoder.write(Buffer.from(chunk));

    if (!data) {
      if (callback) process.nextTick(callback);
      return true;
    }

    if (!sendOutput(data)) {
      return write(data, callback);
    }

    if (callback) process.nextTick(callback);
    return true;
  }) as typeof process.stdout.write;

  // Restores the real stdout (tests)
  return () => {
    process.stdout.write = write;
    installed = false;
  };
}

function sendOutput(data: string): boolean {
  if (typeof process.send !== 'function' || !process.connected) {
    return false;
  }

  try {
    process.send({ cmd: OUTPUT_MESSAGE_CMD, data: { data }, requestId: '' });
    return true;
  } catch {
    // The channel closed (the CLI is exiting)
    return false;
  }
}
