import path from 'node:path';

import { Utils } from '../utils/index.js';

export const ApplyNotes = {
  RESTART_REQUIRED: 'A system restart is required for changes to take effect.',
  NEW_SHELL_REQUIRED: 'Open a new terminal session for the changes to be reflected.',
  NEW_POWERSHELL_REQUIRED: 'Open a new PowerShell window for the changes to be reflected.',
  POWERSHELL_PROFILES_DISABLED: 'PowerShell doesn\'t run profile scripts for you yet (execution policy). Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` for the changes to your PowerShell profile to load.',
  sourceShellRc(): string {
    if (Utils.isWindows()) {
      return 'Open a new PowerShell window for the changes to be reflected.';
    }

    const rc = path.basename(Utils.getPrimaryShellRc());
    return `Source '~/${rc}' for the changes to be reflected.`;
  },
} as const;
