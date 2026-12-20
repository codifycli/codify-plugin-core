import * as cp from 'node:child_process';
import os from 'node:os';

/**
 * Windows support. Codify's own commands on Windows run in Windows PowerShell 5.1 (`powershell.exe`), never in
 * PowerShell 7 (`pwsh`): 5.1 ships with every Windows 10 and 11 and doesn't change underneath us, so resources act the
 * same on every machine. The user's own PowerShell 7 setup is still handled (profiles in file-utils.ts).
 *
 * Nothing in this file runs on macOS or Linux, except the pure helpers, which are unit tested everywhere.
 */

export function isWindows(): boolean {
  return os.platform() === 'win32';
}

export const POWERSHELL = 'powershell.exe';

/**
 * Quotes a value as a PowerShell single quoted string literal: nothing inside it is expanded. A single quote is
 * escaped by doubling it. PowerShell also treats the typographic quotes (‘ ’ ‚ ‛) as single quotes, so they are
 * doubled too.
 */
export function psQuote(value: string): string {
  return `'${value.replaceAll(/['\u2018-\u201B]/g, (quote) => quote + quote)}'`;
}

/**
 * Runs first in every command: no progress bars (in a redirected stdout PowerShell 5.1 serializes them as CLIXML on
 * stderr), UTF-8 output for native commands and PowerShell's own output (the default is the OEM code page). Setting the
 * console encoding throws when there is no console: ignored.
 */
const COMMAND_SETUP = [
  '$ProgressPreference = \'SilentlyContinue\'',
  '$OutputEncoding = [System.Text.Encoding]::UTF8',
  'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
].join('\n');

/**
 * Reloads the environment variables from the registry, the way a new terminal would get them: the machine's
 * (`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`), then the user's (`HKCU\Environment`), which
 * win. `[Environment]::GetEnvironmentVariables(scope)` reads those keys and expands `%VARIABLES%` (REG_EXPAND_SZ).
 *
 * `Path` is merged instead: the machine's entries, then the user's, then the entries of this process that neither has
 * (ex: added by the CLI), without duplicates (case insensitive, ignoring a trailing backslash). A few variables are
 * left alone: the machine key holds `USERNAME=SYSTEM`, `PROCESSOR_ARCHITECTURE` describes this process (x86 under
 * WOW64), and `PSModulePath` is set by each PowerShell for itself.
 *
 * Used before `interactive: true` commands and every refresh command, so a tool installed by an earlier step (winget
 * adds its folder to the user's Path) is found. Profiles are never loaded for Codify's own commands.
 *
 * Variables are prefixed with `codify` so they can't clash with the command's.
 */
export const RELOAD_ENVIRONMENT = String.raw`
$codifySkip = @('USERNAME', 'PROCESSOR_ARCHITECTURE', 'PSModulePath', 'Path')
foreach ($codifyScope in @('Machine', 'User')) {
  $codifyVars = [Environment]::GetEnvironmentVariables($codifyScope)
  foreach ($codifyName in $codifyVars.Keys) {
    if ($codifySkip -notcontains $codifyName) {
      [Environment]::SetEnvironmentVariable($codifyName, [string]$codifyVars[$codifyName], 'Process')
    }
  }
}
$codifyPath = New-Object System.Collections.Generic.List[string]
$codifySeen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$codifyAll = @([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path) -join ';'
foreach ($codifyEntry in $codifyAll.Split(';')) {
  $codifyEntry = $codifyEntry.Trim()
  if ($codifyEntry -and $codifySeen.Add($codifyEntry.TrimEnd('\'))) { $codifyPath.Add($codifyEntry) }
}
$env:Path = $codifyPath -join ';'
Remove-Variable codifySkip, codifyScope, codifyVars, codifyName, codifyPath, codifySeen, codifyAll, codifyEntry -ErrorAction SilentlyContinue
`.trim();

/**
 * The script a command runs as. The exit code is the command's: PowerShell's own exit code only says whether the last
 * statement failed, so a native program's exit code (`$LASTEXITCODE`, ex: winget's) is passed on. A failed cmdlet
 * exits with 1, and so does an exception thrown by the command.
 */
export function buildPowerShellScript(command: string, options: { reloadEnvironment?: boolean } = {}): string {
  return [
    COMMAND_SETUP,
    ...(options.reloadEnvironment ? [RELOAD_ENVIRONMENT] : []),
    '$global:LASTEXITCODE = 0',
    command,
    'if ($?) { exit 0 }',
    'if ($LASTEXITCODE) { exit $LASTEXITCODE }',
    'exit 1',
  ].join('\n');
}

/**
 * Arguments for `powershell.exe`. The script is passed with `-EncodedCommand` (base64 of UTF-16LE) instead of
 * `-Command`: Windows PowerShell 5.1 strips double quotes from a `-Command` argument, so commands with quotes would
 * change meaning, and the encoding keeps non ASCII characters. A command line can be 32767 characters, so a script
 * can be about 12000 characters.
 *
 * `-ExecutionPolicy Bypass` applies to this process only. No profile is loaded.
 */
export function powerShellArgs(script: string): string[] {
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-OutputFormat',
    'Text',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ];
}

/**
 * PowerShell 5.1 can still write errors to a redirected stderr as CLIXML (`#< CLIXML` then `<Objs>` with `<S S="Error">`
 * lines). Turns that back into text; anything else is returned as it is.
 */
export function decodeClixml(text: string): string {
  const start = text.indexOf('#< CLIXML');
  if (start === -1) {
    return text;
  }

  const before = text.slice(0, start);
  const xml = text.slice(start + '#< CLIXML'.length);
  const lines = [...xml.matchAll(/<S S="(?:Error|Warning|Information|Verbose|Debug)">([\S\s]*?)<\/S>/g)]
    .map((match) => match[1]
      .replaceAll(/_x([\dA-Fa-f]{4})_/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', '\'')
      .replaceAll('&amp;', '&'));

  return before + lines.join('');
}

/** Exit codes are a DWORD on Windows. Node reports them unsigned, PowerShell's `$LASTEXITCODE` signed: compare unsigned. */
export function toUnsignedExitCode(exitCode: number): number {
  // eslint-disable-next-line no-bitwise
  return exitCode >>> 0;
}

export interface PowerShellResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs a PowerShell 5.1 script as its own process with pipes, outside the pty (no RunningCommands events, nothing
 * written to stdout). For Codify's own lookups and registry writes, which need their exact output. Never throws: a
 * failure to start is exit code -1.
 */
export async function runPowerShell(script: string, options: { reloadEnvironment?: boolean } = {}): Promise<PowerShellResult> {
  return new Promise((resolve) => {
    cp.execFile(
      POWERSHELL,
      powerShellArgs(buildPowerShellScript(script, options)),
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        resolve({ exitCode: code, stderr: decodeClixml(stderr ?? ''), stdout: stdout ?? '' });
      }
    );
  });
}

/** runPowerShell, blocking. Only for values that are looked up once and cached. */
export function runPowerShellSync(script: string): PowerShellResult {
  const result = cp.spawnSync(POWERSHELL, powerShellArgs(buildPowerShellScript(script)), {
    encoding: 'utf8',
    windowsHide: true,
  });

  return {
    exitCode: result.status ?? -1,
    stderr: decodeClixml(result.stderr ?? ''),
    stdout: result.stdout ?? '',
  };
}

/**
 * A PowerShell expression's value, written as base64 of its UTF-8 bytes so the output can't be mangled by the code
 * page. Decode it with {@link decodeBase64Lines}.
 */
export function base64Output(expression: string): string {
  return `foreach ($codifyValue in @(${expression})) { if ($null -ne $codifyValue) { [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$codifyValue)) } }`;
}

export function decodeBase64Lines(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[\d+/A-Za-z]+=*$/.test(line))
    .map((line) => Buffer.from(line, 'base64').toString('utf8'));
}

/**
 * Kills a process and every process it started (`taskkill /T /F`). Windows has no process groups to signal, and
 * killing only the shell leaves the programs it started running.
 */
export function killProcessTree(pid: number): void {
  try {
    const killer = cp.spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.on('error', () => {});
  } catch {
    // Nothing to kill
  }
}

/**
 * The entries of a `Path` value. Empty entries are dropped.
 */
export function splitPathList(value: string | undefined): string[] {
  return (value ?? '').split(';').map((entry) => entry.trim()).filter(Boolean);
}

/** Path entries are the same folder when they only differ by case or a trailing backslash. */
export function isSamePathEntry(a: string, b: string): boolean {
  return normalizePathEntry(a) === normalizePathEntry(b);
}

function normalizePathEntry(entry: string): string {
  return entry.trim().replace(/[/\\]+$/, '').toLowerCase();
}

/**
 * Adds a folder to a `Path` value. Returns null when it is already there. `atEnd` puts it last (found after the
 * others), else first.
 */
export function addToPathList(value: string | undefined, entry: string, atEnd: boolean): null | string {
  const entries = splitPathList(value);
  if (entries.some((existing) => isSamePathEntry(existing, entry))) {
    return null;
  }

  return (atEnd ? [...entries, entry] : [entry, ...entries]).join(';');
}

/** Removes a folder from a `Path` value. Returns null when it isn't there. */
export function removeFromPathList(value: string | undefined, entry: string): null | string {
  const entries = splitPathList(value);
  const remaining = entries.filter((existing) => !isSamePathEntry(existing, entry));
  return remaining.length === entries.length ? null : remaining.join(';');
}

/**
 * Reads the user's `Path` as it is stored (`%USERPROFILE%` kept, not expanded), from `HKCU\Environment`.
 * `[Environment]::GetEnvironmentVariable('Path', 'User')` would expand it, and writing that back would freeze the
 * references.
 */
export async function readUserPath(): Promise<string> {
  const { exitCode, stderr, stdout } = await runPowerShell(base64Output(
    String.raw`(Get-Item -LiteralPath 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')`
  ));
  if (exitCode !== 0) {
    throw new Error(`Unable to read the user's Path from the registry: ${stderr}`);
  }

  return decodeBase64Lines(stdout)[0] ?? '';
}

/**
 * Writes the user's `Path` to `HKCU\Environment` (as REG_EXPAND_SZ, so `%VARIABLES%` keep working) and tells running
 * programs that the environment changed (WM_SETTINGCHANGE "Environment"), so terminals opened from Explorer or the
 * Start menu get it. `[Environment]::SetEnvironmentVariable(..., 'User')` sends that broadcast; it is called for a
 * variable that doesn't exist (deleting it is a no-op), since setting `Path` through it would write a REG_SZ with the
 * references expanded.
 */
export async function writeUserPath(value: string): Promise<void> {
  const { exitCode, stderr } = await runPowerShell([
    `New-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name 'Path' -PropertyType ExpandString -Value ${psQuote(value)} -Force | Out-Null`,
    String.raw`[Environment]::SetEnvironmentVariable('CODIFY_ENVIRONMENT_CHANGED', $null, 'User')`,
  ].join('\n'));
  if (exitCode !== 0) {
    throw new Error(`Unable to write the user's Path to the registry: ${stderr}`);
  }
}

/**
 * The profile of Windows PowerShell 5.1 that every host loads (`$PROFILE.CurrentUserAllHosts`, `profile.ps1`):
 * consoles, Windows Terminal, the VS Code extension and the ISE. `$PROFILE` alone (CurrentUserCurrentHost) is only
 * loaded by the console host, so a PATH or alias set there is missing in VS Code's terminal.
 *
 * Asked from PowerShell itself, never built by hand: OneDrive's folder backup moves Documents, and so does a policy.
 * Looked up once (5.1 is always installed and the folder doesn't move during a run).
 */
let windowsPowerShellProfile: string | undefined;
export function getWindowsPowerShellProfile(): string {
  if (windowsPowerShellProfile) {
    return windowsPowerShellProfile;
  }

  const { exitCode, stderr, stdout } = runPowerShellSync(base64Output('$PROFILE.CurrentUserAllHosts'));
  const profile = decodeBase64Lines(stdout)[0];
  if (exitCode !== 0 || !profile) {
    throw new Error(`Unable to find the PowerShell profile: ${stderr}`);
  }

  windowsPowerShellProfile = profile;
  return profile;
}

/**
 * The CurrentUserAllHosts profiles of every PowerShell installed: Windows PowerShell 5.1, then PowerShell 7 when
 * `pwsh` is on the Path (reloaded from the registry, so a pwsh installed earlier in the run is found).
 */
export async function getPowerShellProfiles(): Promise<string[]> {
  const profiles = [getWindowsPowerShellProfile()];

  const { exitCode, stdout } = await runPowerShell(
    base64Output(String.raw`if (Get-Command pwsh -CommandType Application -ErrorAction SilentlyContinue) { & pwsh -NoLogo -NoProfile -NonInteractive -Command '$PROFILE.CurrentUserAllHosts' }`),
    { reloadEnvironment: true },
  );
  const pwshProfile = exitCode === 0 ? decodeBase64Lines(stdout)[0]?.trim() : undefined;
  if (pwshProfile && !profiles.some((profile) => profile.toLowerCase() === pwshProfile.toLowerCase())) {
    profiles.push(pwshProfile);
  }

  return profiles;
}

/**
 * Whether Windows PowerShell 5.1 runs profile scripts for this user. Windows client editions default to `Restricted`,
 * which refuses every script, profiles included. The first policy set wins in this order (Process left out: Codify's
 * own processes bypass it); none means Restricted.
 */
export async function powerShellRunsProfiles(): Promise<boolean> {
  const { exitCode, stdout } = await runPowerShell(
    String.raw`$codifyPolicy = @('MachinePolicy', 'UserPolicy', 'CurrentUser', 'LocalMachine') | ForEach-Object { Get-ExecutionPolicy -Scope $_ } | Where-Object { "$_" -ne 'Undefined' } | Select-Object -First 1
if ($codifyPolicy) { "$codifyPolicy" } else { 'Restricted' }`
  );
  if (exitCode !== 0) {
    return true;
  }

  return !['AllSigned', 'Restricted'].includes(stdout.trim());
}
