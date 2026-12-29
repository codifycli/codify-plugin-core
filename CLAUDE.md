# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

`@codifycli/plugin-core` is a TypeScript library for building Codify plugins. Codify is an infrastructure-as-code tool
that manages system resources (applications, CLI tools, settings) through a declarative JSON configuration. This library
provides the core abstractions and runtime for implementing plugins that can create, modify, and destroy system
resources.

## Development Commands

### Testing

```bash
# Run all tests with Vitest
npm test

# Note: `npm test` also runs TypeScript compilation as a posttest step
```

### Building

```bash
# Compile TypeScript to dist/
npm run prepublishOnly

# Or just compile directly
npx tsc
```

### Linting

```bash
# Lint with ESLint (oclif + oclif-typescript + prettier configs)
npx eslint src/
```

### CLI Tool

The package includes a `codify-build` CLI tool (in `bin/build.js`) used by plugin implementations to generate
documentation and validate schemas.

## Architecture

### Core Concepts

**Plugin System Architecture:**

- **Plugin** (`src/plugin/plugin.ts`): Top-level container that manages multiple resource types and handles IPC
  communication with the Codify CLI via the MessageHandler
- **Resource** (`src/resource/resource.ts`): Abstract base class representing a manageable system resource (e.g.,
  homebrew, git config, applications). Each resource must implement:
    - `refresh()`: Query current system state
    - `create()`: Install/create the resource
    - `destroy()`: Uninstall/remove the resource
    - `modify()`: Update individual parameters (optional)
- **Plan** (`src/plan/plan.ts`): Represents a set of changes to transform current state into desired state, similar to
  Terraform plans. Contains a ChangeSet with parameter-level operations (ADD/REMOVE/MODIFY/NO-OP) and resource-level
  operation (CREATE/DESTROY/MODIFY/RECREATE/NO-OP)
- **ResourceController** (`src/resource/resource-controller.ts`): Orchestrates the full lifecycle: validation →
  planning → application. Handles both stateful mode (tracks state between runs) and stateless mode (declarative only)

**Stateful vs Stateless Modes:**

- **Stateless**: Plans computed by comparing desired config against current system state. Only manages parameters
  explicitly declared in config.
- **Stateful**: Tracks previous state. Enables destroy operations and more granular change detection. Plans compare
  desired vs state, then match state to current system state.

**Stateful Parameters** (`src/stateful-parameter/stateful-parameter.ts`):

- Parameters that have their own lifecycle tied to the parent resource (e.g., homebrew formulas, nvm node versions)
- Implement their own `refresh()`, `add()`, `modify()`, `remove()` methods
- Can be array-based (`ArrayStatefulParameter`) for managing collections

**PTY Abstraction** (`src/pty/`):

- `BackgroundPty`: Executes commands asynchronously during refresh/plan operations. Multiple commands can run in
  parallel. Killed after planning completes.
- `SequentialPty`: Executes commands synchronously during apply operations to ensure ordered execution and proper error
  handling
- `getPty()`: Access current PTY from async local storage context
- All shell execution goes through this abstraction for consistent output handling and root privilege escalation
- **Output rule**: plugin stdout is command output. `SequentialPty`/`BackgroundPty` write all of it there, and the CLI
  hides it unless the apply is verbose or a resource is taking a while. Messages the user must always see go to stderr
  through `Utils.log()` (a plain `console.log` is hidden by default). `VerbosityLevel` no longer affects output.
- **stdout goes over IPC** (`src/messages/stdout-over-ipc.ts`, installed by `runPlugin()`): every
  `process.stdout.write` is sent to the CLI as an `output { data }` message (`OUTPUT_MESSAGE_CMD`) on the same channel
  as the other messages, so output, command events and responses arrive in the order they were sent. Byte chunks are
  decoded with a `StringDecoder` (characters split between chunks are kept). Falls back to the real stdout when there
  is no IPC channel. The CLI keeps the logs of each resource (shown when it fails); `SpawnError` still includes the
  whole `Output:` of the failed command.
- **`RunningCommands`** (`src/pty/running-commands.ts`): each command tells the CLI when it starts and finishes
  (`command_started { id, command, cwd, acceptsInput, canStop }` / `command_finished { id, exitCode }`, IPC, no reply).
  The CLI prints `Running command: ...` from it and names the command of a slow resource. The CLI can send
  `commandInput { id, data }` (the user typed into the command) and `commandStop { id }` (Ctrl+C, then SIGHUP and
  SIGKILL, `stopPtyCommand`). Plugins that run commands themselves should register them too. A command killed by a signal exits with 128 + n (error).
- **Shell startup output** (`src/pty/startup-output.ts`): rc files can print on startup (a greeting, a fortune). Each
  `SequentialPty` command prints a marker first (`startupMarker`, in two parts so `set -x` doesn't print it) and
  `StartupOutputFilter` drops what comes before it, from `data` and from stdout (held back until the marker arrives;
  everything is kept if it never does). `BackgroundPty` doesn't need it: its commands write to their own FIFO, so
  what the base shell prints never gets in. It sets `TERM_PROGRAM=codify` like the `SequentialPty`, so rc files can
  skip things for Codify. The initialize response says so with `ignoresShellStartupOutput: true` (not in
  `@codifycli/schemas` yet): the CLI then only fails its shell check when the shell waits for input.
- These messages (and `output`) are defined here, not in `@codifycli/schemas` yet. Plugins using them need a CLI that understands
  them: set `minSupportedCliVersion`.

**IPC Communication** (`src/messages/`):

- `MessageHandler`: Processes messages from Codify CLI (initialize, plan, apply, validate, import, match)
- `MessageSender`: Sends responses and requests (e.g., sudo password prompts) back to CLI
- Messages validated against schemas from `@codifycli/schemas`

### Directory Structure

```
src/
├── plugin/          - Plugin class and main entry point
├── resource/        - Resource base class, settings, controller
├── plan/            - Plan calculation and change set logic
├── stateful-parameter/ - Stateful parameter abstractions
├── pty/             - Pseudo-terminal abstraction for shell commands
├── messages/        - IPC message handlers and senders
├── utils/           - File utilities, path resolution, debug logging
└── common/          - Shared errors and types
```

### Key Files

- `src/index.ts`: Main entry point with `runPlugin()` function
- `src/plugin/plugin.ts`: Core plugin implementation (~290 lines)
- `src/resource/resource.ts`: Abstract Resource class
- `src/resource/resource-controller.ts`: Resource lifecycle orchestration
- `src/resource/resource-settings.ts`: Configuration schema for resources (parameter settings, OS support, allow
  multiple, etc.)
- `src/plan/plan.ts`: Plan calculation logic (~500 lines)
- `src/plan/change-set.ts`: Parameter-level diff algorithm
- `src/resource/parameter-paths.ts`: Typed parameter paths (`ConfigPath<T>`), path parsing and JSON schema lookup
- `src/resource/parsed-parameter-setting.ts`: Parameter settings parser (equality, filtering, sensitivity, stateful)
- `src/utils/schema-utils.ts`: `findUndescribedFields()` for enforcing schema documentation in plugin builds
- `bin/build.js`: Documentation/schema builder for plugin implementations

### Resource Settings

Resources are configured via `ResourceSettings<T>` returned by `getSettings()`:

- `id`: Unique type identifier
- `schema`: JSON Schema or Zod schema for validation
- `operatingSystems`: Supported OS platforms (darwin/linux/win32)
- `linuxDistros`: Supported Linux distributions (optional)
- `allowMultiple`: Whether multiple instances can coexist (requires `matcher` function)
- `parameterSettings`: Per-parameter configuration (types, equals functions, transformations, stateful parameters,
  sensitivity). Keys are top level parameter names or typed nested paths (`'envFiles[*].contents[*].value'`) used only
  when a nested value needs a setting. Parsed into one normalized `ParsedParameterSetting` per top level parameter by
  `src/resource/parsed-parameter-setting.ts` (merges stateful parameter defaults, infers array/object types from the
  schema, resolves equality/filtering/sensitive paths). Nothing outside that file should special case stateful,
  array or nested parameters.
- `parameterSettings.<name>.primary`: one of the optional parameters most people set (top level only; required
  parameters count as primary and can't be marked). The CLI asks for them on `codify apply <type>`; editors show them
  first. Sent as `ResourceDefinition.primaryParameters`
- **Version parameters** (`type: 'version'`, or a list with `itemType: 'version'`, `src/utils/versions.ts`,
  `src/resource/version-parameters.ts`, `src/utils/release-cache.ts`): release numbers match by segment (`1.10` is any
  1.10.x, never 1.1.x), npm style ranges (`>=1.4`, `^22`) with semver, and the keywords `current` (anything installed),
  `latest` and `lts` (the newest (LTS) release, rolling). Optional hooks on the parameter setting (`releases`,
  `latest`, `exists`, `lts`) let plans look releases up; `lts` must be set for the `lts` keyword to validate, and
  `lts: true` needs `releases`. Plan and import share one step after refresh (`VersionParameters.label`): an
  installed version that fits the config is reported with the config's wording, otherwise as installed. Plan then
  compares strings and import writes the result (import labels against `context.originalDesiredConfig`, not the
  refresh defaults). Plan also resolves what nothing installed fits (`resolve`: `latest` from the cheapest hook,
  ranges and partials from `releases`, preferring LTS) and checks that release numbers to install exist. A lookup that
  fails never fails the plan: apply resolves it again right before the value reaches the resource
  (`resolveVersionsForApply`, after `create` for stateful parameters). Without any hook, `latest` is kept like
  `current`. Answers are cached for an hour per resource, parameter and identifying parameters (`ReleaseCache`,
  `CODIFY_RELEASE_CACHE_DIR` moves it), and `prefetch` starts `latest` / `lts` lookups before refresh
- **Virtual resources** (`resolve` message from `@codifycli/schemas` 2.5, destroy `choices` 2.6, `src/resource/virtual-resource.ts`): a
  `VirtualResource` (ex: node) installs nothing itself. `providerTypes()` lists the resources of the same plugin it can
  resolve to (checked by `Plugin.create`); `resolve(config, { intent, declared, providers })` answers what is already
  `satisfied`, the `resources` to plan instead (merged by the CLI into a declared resource that matches) and `notes`.
  `providers.plan(type, parameters)` plans a provider's config without applying it (NOOP: it has it, CREATE: not
  installed) and `providers.installed(type, parameters)` imports what it has (concrete values). Its schema, validation and suggestions work like any resource's. Import and refresh call `current(config)`
  (what the machine has); a plan, create or destroy throws an "update Codify" error for CLIs that don't resolve. The
  initialize response marks it `virtual` with its `providers`. `RuntimeResource.current` reports the runtime on PATH
  (`currentVersion`: a declared version it fits is kept, else the one on PATH with as many parts, `20` → `24`). `RuntimeResource` (`src/resource/runtime-resource.ts`) is the helper for runtimes: providers
  are `{ type, versions, default?, parameters?, version?, accepts?, onlyWhenDeclared? }` (`version(config)`: how the
  provider writes the version, ex: `temurin-21` for mise's java; `accepts(version, config)`: what it can install, ex:
  no ranges for mise-tool, only OpenJDK for jenv; `matches(config)`: whether its installs can satisfy the config, before
  a declared one counts as covering it; `onlyWhenDeclared`: never installed with unless the user declares
  it). Override `fits(config, installed)` to check more than the version (`InstalledRuntime.variant`, ex: the Java
  distribution) and `describeWanted(config)` for messages. It resolves to nothing when `probe()` finds a fitting version on
  PATH (for `latest` / `lts`, the release `releases()` says they point to now, on PATH or in any provider's installs;
  without the hook or offline, the providers decide), else a declared provider (only the version added, its default left to the user), a provider that has it, one
  that is installed, then `defaultProvider()`. A destroy answers `choices` (schemas 2.6): every version installed in every provider whose installs
  `matches` (read with `providers.installed`, concrete versions like `26.1.0`: the CLI removes them as items, and an
  item removal compares items as written), the version the config matches `selected` (nothing without a version, so
  `codify uninstall node` asks) and also in `resources`; a runtime on PATH no provider has is `unmanaged`. Managers are
  never removed
- **Suggestions** (`suggest` message from `@codifycli/schemas` 2.2, `Plugin.suggest`, `ResourceController.suggest`,
  `src/resource/suggestions.ts`): values for a parameter while the user writes it, from their machine (the CLI's
  prompts, the dashboard's editor when a CLI is connected). `parameterSettings.<name>.suggest(query, parameters)` is the
  resource's own; without it `directory` / `file` parameters suggest the folders (and files) under what's typed
  (`src/utils/path-suggestions.ts`: names only, hidden entries once the name starts with a dot, `~` kept) and version
  parameters the installed versions (a stateful parameter's refresh), the values of the other version parameters and
  the keywords. Runs in the background PTY like refresh, and never throws. `type: 'file'` works like `directory`
  (expanded and compared as a path) and suggests files too
- `parameterSettings.<name>.destroyItems`: the array parameter holds items the resource manages (formulae of homebrew,
  versions of nvm). `codify destroy` asks which items to remove and sends a stateful plan with `desired` = state minus
  those items. The type only allows it on array parameters
- `isSensitive`: Marks resource as sensitive (prevents auto-import, hides values)
- `dependencies`: Resource IDs this resource depends on (soft: only orders resources present in the config)
- `requires`: Resource IDs that must exist (ex: `homebrew`, `xcode-tools` on macOS). The CLI adds a default config for
  missing ones. A list applies on every OS; OS specific ones are a list per OS keyed like a config's `os`
  (`{ macOS: ['homebrew'], linux: ['curl'] }`, `src/resource/requires.ts`). The initialize response
  (`ResourceDefinition.requires`) gets the list of the OS the plugin runs on. Don't branch on the OS in getSettings()
  for it: `describeResources()` keeps every OS
- **`describeResources(pluginName, resources)`** (`src/plugin/describe.ts`): what initialize and getResourceInfo send,
  plus `requires` per OS, built from getSettings() without a CLI, IPC or shell. Plugin builds call it to collect registry
  metadata. The IPC handlers use the same `resourceDefinition()` / `resourceInfo()`
- `refreshInput`: how `refresh()` is called from a partial config, for import, refresh and destroy: `requiredParameters`
  (asked first; defaults to the identifying parameters, else the schema's `required`; must be set when the schema has a
  conditional `required`), `keys` (the parameters passed, default all), `defaultValues` (passed instead of null) and
  `map` (import only, for inputs the other two can't express)
- **Import results** become the user's config: parameters whose refresh returned null (not set on the system) are left out
- `import`: `disabled` (can't be imported, ex: action) and `supersededBy` (skipped by import all in favor of another
  resource, ex: alias by aliases)
- `destroy`: `mode` (`resource` default; `itemsOnly`: destroying removes the `destroyItems` parameters' items instead,
  planned as a modify, ex: apt, npm; `never`) and `removeStatefulParametersFirst`
- `registry`: `category`, `keywords`, `homepage`, `alternatives`, `defaultConfig`, `exampleConfigs`. Sent in the
  resource info under `registry` and read by plugin builds to fill the registry; the CLI doesn't use them
- **Protocol** (`@codifycli/schemas` 2.0): `ResourceDefinition` (initialize) carries `primaryParameters`,
  `import { disabled, supersededBy }` and `destroy { mode, itemParameters }`; `getResourceInfo` carries the schema,
  `refreshInput { requiredParameters }` and `registry`. Plugins built with 3.0 need a CLI that reads this format
  (set `minSupportedCliVersion`)
- **Shell detection**: `Utils.getShell()` / `getShellRcFiles()` go through `shellFromPath()`, which matches the shell's
  file name exactly (`fish`, `tcsh`, `dash`...). Don't match on the end of the path: fish, csh and ksh end with "sh"
- **System packages**: `Utils.installViaPkgMgr` / `uninstallViaPkgMgr` use Homebrew on macOS, else the first of apt,
  dnf, yum and pacman on PATH (`Utils.getPackageManager()` says which). Each manager's options take `flags` and
  `packageName` (the name to use with that manager, ex: `{ pacman: { packageName: 'github-cli' } }` for `gh`; empty
  means nothing to install there). pacman upgrades the system (`-Syu`) on the first install of a run, since Arch
  doesn't support partial upgrades, then installs with `-S --needed` (`{ pacman: { sync: true } }` syncs again, after
  adding a repository); uninstall removes only the installed packages
  (`-Rns`). Installing throws when no package manager is found. `Utils.isArchBased()` is true on Arch and its
  derivatives (`/etc/arch-release` or `ID_LIKE=arch`, parsed by `src/utils/os-release.ts`)
- **Validation after apply**: stateful plans use the previous values (`currentConfig`) as the state, so removed items
  are checked and other installed items are ignored. Stateless plans use desired / desired
- **Stateful plans filter array elements and object keys by state + desired**: elements in the state but not in desired
  are removed, elements in neither (other installed packages) are left alone

### Windows (the host plugin)

On Windows the plugin runs natively for resources whose `operatingSystems` include `OS.Windows` (Linux resources run
inside WSL through the Linux code path, unchanged). Design: codifycli/codify `docs/windows-support.md`, section 3.
Pure helpers are in `src/utils/windows.ts` and `src/utils/winget.ts`, unit tested on every OS.

- **Commands run in Windows PowerShell 5.1** (`powershell.exe`, never `pwsh`), with `-NoProfile -NonInteractive
  -ExecutionPolicy Bypass -EncodedCommand` (`powerShellArgs`; encoded because 5.1 strips double quotes from
  `-Command`). `buildPowerShellScript` passes a native program's exit code on (`$LASTEXITCODE`); a failed cmdlet or a
  throw is 1. Commands passed to `$.spawn` are PowerShell.
- `SequentialPty`: a ConPTY (node-pty) per command. No startup marker (no profile is loaded). Stopping writes Ctrl+C,
  then kills the process tree with `taskkill /T /F` (`stopWindowsPtyCommand`).
- `BackgroundPty`: no shared shell and no mkfifo: each command is its own PowerShell process with pipes, up to 8 at a
  time (`ConcurrencyLimit`), with the environment reloaded like the Unix one sources the rc files.
- `interactive: true` (and every refresh command) reloads the environment from the registry first
  (`RELOAD_ENVIRONMENT`: machine then user variables, `Path` merged with the process's), so a tool installed by an
  earlier step is found.
- `requiresRoot` / `stdin` commands still go to the CLI (`COMMAND_REQUEST`), which runs them elevated.
- `Utils.installViaPkgMgr` / `uninstallViaPkgMgr` use winget (`PackageManager.WINGET`, ids like `Git.Git`, options
  `{ winget: { packageName, flags } }`). winget's "already installed" / "no applicable upgrade" exit codes are success,
  "restart required to finish" is success plus a reboot request (`WingetExitCode`, `wingetInstallOutcome`).
- `FileUtils.addToShellRc` / `addAllToShellRc` / `removeLineFromShellRc` use the `$PROFILE.CurrentUserAllHosts` of
  every installed PowerShell (5.1, and 7 when `pwsh` is on the Path), asked from PowerShell. `addPathToShellRc` /
  `removePathFromShellRc` edit the user's `Path` in `HKCU\Environment` (REG_EXPAND_SZ kept) and broadcast
  WM_SETTINGCHANGE. `Utils.getShell()` is `Shell.POWERSHELL`.
- **Reboots**: `requestReboot(reason)` sends `reboot_request { resourceType, reason }` (no reply). The resource's apply
  is then not validated. Defined here until `@codifycli/schemas` 2.7 (`MessageCmd.REBOOT_REQUEST`) is published.
- The initialize response's definitions carry `requiresByOs` (every OS, from `requiresByOs()`), so the CLI on Windows
  can add required resources for WSL. Also typed locally until schemas 2.7.

## Implementation Notes

### Testing

- Uses Vitest with `pool: 'forks'` configuration for isolated test execution
- Test files use `.test.ts` suffix and are excluded from compilation
- TypeScript compilation runs as a posttest step to catch type errors

### Module System

- Uses ES modules (`"type": "module"` in package.json)
- Module resolution: `Node16` with `.js` extensions in imports (even for `.ts` files)
- Target: ES2022
- Requires Node.js >=22.0.0

### Parameter Matching and Filtering

Array parameters support custom matching logic:

- `isElementEqual`: Function to compare array elements
- `filterInStatelessMode`: Controls how current state is filtered against desired state in stateless mode
- Default behavior: filters current arrays to only include elements matching desired config (prevents spurious deletes)

### Path Handling

Utility functions in `src/utils/functions.ts`:

- `tildify()`: Convert absolute paths to use `~`
- `untildify()`: Expand `~` to home directory
- `resolvePathWithVariables()`: Resolve paths with variables like `$CODIFY_*`
- Path transformations are commonly used in `InputTransformation` for file/directory parameters

### CI/CD

GitHub Actions workflow (`.github/workflows/unit-test-ci.yaml`):

- Runs on push to any branch
- Tests on: `ubuntu-latest`, `macos-latest`, `windows-latest`. Tests of the Unix shells are skipped on Windows
  (`describe.skipIf(process.platform === 'win32')`); Windows-only tests use `describe.runIf` / `it.runIf`
- Node.js version: 22.x
- Commands: `npm ci` → `npm run test`

Releasing: bump `version` in `package.json` and `package-lock.json` in the pull request. Merging to main publishes a
version that isn't on npm yet (`.github/workflows/publish.yaml`, tests first) and tags the commit `v<version>`; without a
bump nothing is published. Betas: run "Publish to npm" by hand on the branch.

### Dependencies

Key dependencies:

- `@codifycli/schemas`: Shared schema definitions and types
- `node-pty`: PTY (1.2 betas bundle prebuilt binaries for all platforms, so no install script is needed) for shell command execution
- `ajv`: JSON Schema validation
- `zod`: Alternative schema validation (v4)
- `clean-deep`: Remove null/undefined from objects
- `lodash.isequal`: Deep equality checks
