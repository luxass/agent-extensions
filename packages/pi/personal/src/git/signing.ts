const DISABLED = /^(?:false|no|off|0|)$/i;
const SIGNING_KEY = /^commit\.gpgsign$/i;

/** Check Git's global -c overrides separately from writes made by git config. */
export function disablesSigning(options: string[], configArgs: string[]): boolean {
  if (options.some((arg) => /^(?:-c)?commit\.gpgsign=(?:false|no|off|0|)$/i.test(arg))) return true;
  const key = configArgs.findIndex((arg) => SIGNING_KEY.test(arg));
  if (key < 0) return false;
  const value = configArgs[key + 1];
  return (
    (value !== undefined && DISABLED.test(value)) ||
    configArgs.some((arg) => /^(?:--unset(?:-all)?|unset)$/.test(arg))
  );
}

/** Match indexed configuration pairs, including assignments in separate exports. */
export function overridesSigning(assignments: string[]): boolean {
  const disabled = new Set<string>();
  const keys = new Set<string>();
  for (const arg of assignments) {
    if (
      arg.startsWith("GIT_CONFIG_PARAMETERS=") &&
      /\bcommit\.gpgsign=(?:false|no|off|0|)(?:\s|$)/i.test(arg.replace(/["']/g, ""))
    )
      return true;
    const match = /^GIT_CONFIG_(KEY|VALUE)_(\d+)=(.*)$/i.exec(arg);
    if (!match) continue;
    const index = match[2]!;
    const value = match[3]!;
    if (match[1]!.toUpperCase() === "KEY") {
      if (SIGNING_KEY.test(value)) keys.add(index);
    } else if (DISABLED.test(value)) disabled.add(index);
  }
  return [...keys].some((key) => disabled.has(key));
}
