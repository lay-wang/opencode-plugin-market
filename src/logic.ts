import Fuse from "fuse.js"

/** Scope of an npm name: "@scope/name" -> "@scope", "name" -> "". */
export const scopeOf = (name: string) => (name.startsWith("@") ? name.split("/")[0] : "")

/** Name with the scope and an `opencode-` prefix removed. */
export const core = (name: string) => name.replace(/^@[^/]+\//, "").replace(/^opencode-/, "")

/**
 * Two names for the same package: identical, or the same scope with the same name once the `opencode-` prefix is
 * dropped. A different scope is a different package, never a match.
 */
export const samePackage = (a: string, b: string) => a === b || (scopeOf(a) === scopeOf(b) && core(a) === core(b))

/** A spec that does not come from the npm registry: a directory, a tarball, or a git URL. */
export const localSpec = (spec: string) => /^(\.|\/|~|file:|git\+|git:|github:|https?:)/.test(spec)

const parts = (version: string) => version.split(/[.+-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : 0))

/** True when `latest` is a version ahead of `current`. Unparsable parts count as 0, so a pre-release is not newer. */
export const newer = (latest: string, current: string) => {
  const a = parts(latest)
  const b = parts(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0)
    if (delta !== 0) return delta > 0
  }
  return false
}

/** What a search reads. `label` is the human category name, added only for the index. */
export type Searchable = { title: string; name: string; description: string; keywords: string; label: string }

/**
 * Fuzzy match, best hit first, with the same key weights and tolerance OpenDock's own site uses. A plain substring
 * test missed typos, extra words and the order of words, and it left results ordered by popularity rather than by
 * how well they matched. Built per query: ~20ms for the whole catalog is cheaper than keeping a stale index.
 */
export function search<T extends Searchable>(items: T[], query: string): T[] {
  const fuse = new Fuse(items, {
    keys: [
      { name: "title", weight: 3 },
      { name: "name", weight: 3 },
      { name: "description", weight: 2 },
      { name: "label", weight: 2 },
      { name: "keywords", weight: 1.5 },
    ],
    threshold: 0.35,
    ignoreLocation: true,
    minMatchCharLength: 2,
  })
  return fuse.search(query).map((hit) => hit.item)
}
