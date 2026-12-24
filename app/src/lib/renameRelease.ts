/** Why a release name cannot be used, or null. The engine checks it again. */
export function releaseNameError(name: string): string | null {
  if (!name) return "Enter a name.";
  const bad = /[\\/:*?"<>|]/.exec(name);
  if (bad) return `The name cannot contain ${bad[0]}`;
  if (name.endsWith(".")) return "The name cannot end with a dot.";
  return name.length > 200 ? "The name is too long." : null;
}
