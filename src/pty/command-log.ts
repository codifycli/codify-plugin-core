import stripAnsi from 'strip-ansi';

// Moves the cursor to the start of the line (ESC [ G, ESC [ 0 G, ESC [ 1 G): spinners redraw with it instead of \r
// eslint-disable-next-line no-control-regex
const CURSOR_TO_LINE_START = /\u001B\[[01]?G/g;
// A spinner frame on its own: braille dots (npm, ora) or | / - \
const SPINNER_FRAME = /^[⠀-⣿|/\\-]+$/;
// Longest line in progress kept (a progress bar that never prints a newline)
const MAX_PARTIAL_LENGTH = 4096;

/**
 * The last lines of the commands a pty ran, as a terminal would end up showing them: output arrives in chunks, lines
 * redrawn in place (progress bars, spinners) keep their final state, spinner frames and the lines that only cleared
 * one are dropped and blank lines are collapsed. Shown to the user when an apply fails.
 */
export class CommandLog {
  private readonly lines: string[] = [];
  private partial = '';

  constructor(private readonly maxLines: number) {}

  /** Command output, in chunks as it arrives */
  append(chunk: string): void {
    const parts = (this.partial + chunk).split('\n');
    const partial = parts.pop() ?? '';
    this.partial = partial.length > MAX_PARTIAL_LENGTH ? partial.slice(-MAX_PARTIAL_LENGTH) : partial;

    for (const part of parts) {
      this.addLine(part);
    }
  }

  /** A whole line of our own (ex: `Running command: ...`). Ends the line in progress */
  appendLine(line: string): void {
    this.flush();
    this.addLine(line);
  }

  /** The lines, including the line in progress (prompts usually don't end with a newline) */
  getLines(): string[] {
    const partial = clean(this.partial);
    const lines = partial && !SPINNER_FRAME.test(partial.trim()) ? [...this.lines, partial] : [...this.lines];
    while (lines.at(-1) === '') {
      lines.pop();
    }

    return lines.slice(-this.maxLines);
  }

  private flush(): void {
    if (this.partial) {
      this.addLine(this.partial);
      this.partial = '';
    }
  }

  private addLine(raw: string): void {
    const line = clean(raw);
    const blank = line.trim() === '';

    // A spinner frame, or a line that only cleared one (blank lines the command printed are kept)
    if (SPINNER_FRAME.test(line.trim()) || (blank && raw.trim() !== '')) {
      return;
    }

    // One blank line at most, and none at the start
    if (blank && (this.lines.length === 0 || this.lines.at(-1) === '')) {
      return;
    }

    this.lines.push(blank ? '' : line);
    if (this.lines.length > this.maxLines) {
      this.lines.splice(0, this.lines.length - this.maxLines);
    }
  }
}

/** What a terminal shows for a line: escape codes removed, and the text after the last carriage return */
function clean(raw: string): string {
  const segments = stripAnsi(raw.replaceAll(CURSOR_TO_LINE_START, '\r')).split('\r');
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i].trim()) return segments[i].trimEnd();
  }

  return '';
}
