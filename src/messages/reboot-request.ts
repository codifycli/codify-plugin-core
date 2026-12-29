import { nanoid } from 'nanoid';

/**
 * Plugin → CLI, no reply: `{ resourceType?, reason? }`. The machine must restart before the apply can continue (ex:
 * enabling the Windows features WSL needs). The CLI stops after the current resource, saves the run and resumes it
 * after the restart.
 *
 * Defined here until `@codifycli/schemas` 2.7 is published (`MessageCmd.REBOOT_REQUEST`, `RebootRequestData`). Plugins
 * that use it need a CLI that understands it: set `minSupportedCliVersion`.
 */
export const REBOOT_REQUEST_MESSAGE_CMD = 'reboot_request';

export interface RebootRequestData {
  resourceType?: string;
  /** Why a restart is needed, shown to the user (at most 500 characters) */
  reason?: string;
}

/** The resource being applied, so a reboot request names it. Applies run one at a time. */
let applyingResourceType: string | undefined;
let rebootRequested = false;

export const RebootRequests = {
  /** Called by Plugin.apply around each resource apply */
  startApply(resourceType: string): void {
    applyingResourceType = resourceType;
    rebootRequested = false;
  },

  finishApply(): void {
    applyingResourceType = undefined;
  },

  /** Whether the resource being applied asked for a restart (its validation can't pass before it) */
  wasRequested(): boolean {
    return rebootRequested;
  },
};

/**
 * Asks the CLI to restart the machine before the apply continues. Call it from create, modify or destroy once the
 * change that needs the restart is made, then return normally: the apply of this resource is done, it isn't validated
 * (what it changed shows only after the restart), and the CLI resumes with the next resources after the restart.
 */
export function requestReboot(reason?: string): void {
  rebootRequested = true;

  if (typeof process.send !== 'function' || !process.connected) {
    return;
  }

  const data: RebootRequestData = {
    ...(applyingResourceType && { resourceType: applyingResourceType }),
    ...(reason && { reason: reason.slice(0, 500) }),
  };

  try {
    process.send({ cmd: REBOOT_REQUEST_MESSAGE_CMD, data, requestId: nanoid(8) });
  } catch {
    // The channel closed (the CLI is exiting)
  }
}
