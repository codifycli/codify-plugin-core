import { MessageHandler } from './messages/handlers.js';
import { sendStdoutOverIpc } from './messages/stdout-over-ipc.js';
import { Plugin } from './plugin/plugin.js';

export * from './common/apply-notes.js'
export * from './errors.js'
export { REBOOT_REQUEST_MESSAGE_CMD, RebootRequestData, requestReboot } from './messages/reboot-request.js'
export * from './messages/sender.js'
export { OUTPUT_MESSAGE_CMD } from './messages/stdout-over-ipc.js'
export * from './plan/change-set.js'
export * from './plan/plan.js'
export * from './plan/plan-types.js'
export * from './plugin/plugin.js'
export * from './plugin/describe.js'
export * from './pty/background-pty.js';
export * from './pty/index.js'
export * from './pty/running-commands.js';
export * from './pty/seqeuntial-pty.js';
export * from './pty/startup-output.js';
export * from './resource/parameter-paths.js';
export { ParameterEquals } from './resource/parsed-parameter-setting.js';
export * from './resource/parsed-resource-settings.js';
export * from './resource/requires.js';
export * from './resource/resource.js'
export * from './resource/resource-settings.js'
export * from './resource/runtime-resource.js'
export * from './resource/virtual-resource.js'
export * from './stateful-parameter/stateful-parameter.js'
export * from './utils/file-utils.js'
export * from './utils/functions.js'
export * from './utils/schema-utils.js'
export * from './utils/index.js'
export * from './utils/os-release.js'
export * from './utils/verbosity-level.js'
export * from './utils/versions.js'
export * from './utils/release-cache.js'
export * from 'zod/v4';
export * from './utils/shell-escape.js'
export * from './utils/windows.js'
export * from './utils/winget.js'

export async function runPlugin(plugin: Plugin) {
  // Command output goes to the CLI in order with the other messages
  sendStdoutOverIpc();

  const messageHandler = new MessageHandler(plugin);
  process.on('message', (message) => messageHandler.onMessage(message))

  process.on('beforeExit', () => {
    plugin.kill();
  })
}
