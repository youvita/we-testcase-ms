/** Words that say nothing about which module a name means. */
const FILLER = new Set(["and", "the", "for", "with", "management", "module", "page", "screen", "settings"]);
const words = (name: string) =>
  new Set(name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !FILLER.has(w)));

/**
 * Existing modules a new module name probably means: "Login" for
 * "Login & Security", or the same name in other letter case.
 */
export function similarModules(name: string, existing: string[]): string[] {
  const own = words(name);
  return existing
    .filter((other) => other !== name)
    .filter((other) => other.toLowerCase() === name.toLowerCase() || [...words(other)].some((w) => own.has(w)))
    .slice(0, 3);
}
