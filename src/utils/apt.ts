/**
 * What went wrong in a failed `apt-get update`, for the user. apt fails the whole update when a single repository
 * fails, so the install still runs with the package lists apt already has; this explains the failure in the log and
 * in the install error if that fails too.
 */
export function aptUpdateProblem(output: string): string {
  // "Release file for http://... is not valid yet (invalid for another 10h 11min 33s)": the machine's clock is behind, so
  // the repositories' signed package lists look like they come from the future. Common on fresh or restored VMs.
  if (/is\s+not\s+valid\s+yet/.test(output)) {
    return 'The clock of this machine is behind, so apt rejects the package lists as being from the future ("not valid'
      + ' yet"). Turn on time sync with `sudo timedatectl set-ntp true`, check the time with `timedatectl`, and try again.';
  }

  // The error lines, without the progress output (`E: ...`, wrapped over several lines by the terminal)
  const errors = output.replace(/\s+/g, ' ').match(/(?:^| )(?:E|Err): .*?(?= (?:E|Err|W): |$)/g) ?? [];
  return errors.length > 0 ? errors.map((e) => e.trim()).join('\n') : output.trim().split('\n').slice(-3).join('\n');
}
