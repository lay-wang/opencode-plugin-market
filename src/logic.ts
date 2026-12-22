import Fuse from "fuse.js"

/** Name with the scope and an `opencode-` prefix removed. */
export const core = (name: string) => name.replace(/^@[^/]+\//, "").replace(/^opencode-/, "")

/** The package part of a spec: `@scope/name@1.2.3` becomes `@scope/name`. */
export const bareSpec = (spec: string) => spec.replace(/@[^@/]*$/, "")

/**
 * Pairs `-id` lines with the package they disable. Exact names are tried first (with versions dropped, so
 * `-@scope/thing@1.2.3` pairs with `@scope/thing`); only then the runtime shorthand (`-tavily` for
 * `opencode-tavily`), and only when exactly one unpaired package has that core name.
 */
export function pairDisabled(specs: readonly string[]): Map<string, string> {
  const active = specs.filter((spec) => !spec.startsWith("-"))
  const pairs = new Map<string, string>()
  const taken = new Set<string>()
  for (const line of specs) {
    if (!line.startsWith("-")) continue
    const inner = bareSpec(line.slice(1))
    const match = active.find((spec) => !taken.has(spec) && bareSpec(spec) === inner)
    if (!match) continue
    pairs.set(line, match)
    taken.add(match)
  }
  for (const line of specs) {
    if (!line.startsWith("-") || pairs.has(line)) continue
    const inner = bareSpec(line.slice(1))
    if (!inner) continue
    // Ambiguity is global: an exact-paired package still owns its core name, so a shorthand line that could
    // mean either package pairs neither.
    const candidates = active.filter((spec) => core(bareSpec(spec)) === inner)
    if (candidates.length !== 1 || taken.has(candidates[0])) continue
    pairs.set(line, candidates[0])
    taken.add(candidates[0])
  }
  return pairs
}

/**
 * Where OpenCode keeps a package's downloaded copies: `~/.cache/opencode/npm/<name>@<spec>/<generation>/`. Scoped
 * packages sit one folder deeper. The folder to scan and the entry prefix are all a cleanup needs.
 */
export function cacheSlot(name: string): { dir: string; prefix: string } {
  const slash = name.indexOf("/")
  if (name.startsWith("@") && slash > 0) return { dir: name.slice(0, slash), prefix: `${name.slice(slash + 1)}@` }
  return { dir: "", prefix: `${name}@` }
}

/** The `-id` line that switches this package off, under any of the spellings `disableIndex` knows. */
export const offLine = (index: Map<string, string>, spec: string) =>
  index.get(spec) ?? index.get(bareSpec(spec)) ?? index.get(core(bareSpec(spec)))

/** Package names identify plugins exactly; `opencode-foo` and `foo` are different packages. */
export const samePackage = (a: string, b: string) => a === b

/** A spec that does not come from the npm registry: a directory, a tarball, or a git URL. */
export const localSpec = (spec: string) => /^(\.|\/|~|file:|git\+|git:|github:|https?:)/.test(spec)

type ParsedVersion = { main: number[]; pre: Array<number | string> }

const parseVersion = (version: string): ParsedVersion => {
  const [corePart] = version.split("+")
  const dash = corePart.indexOf("-")
  const mainText = dash < 0 ? corePart : corePart.slice(0, dash)
  const preText = dash < 0 ? "" : corePart.slice(dash + 1)
  return {
    main: mainText.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : 0)),
    pre: preText
      ? preText
          .split(".")
          .filter(Boolean)
          .map((part) => (/^\d+$/.test(part) ? Number(part) : part.toLowerCase()))
      : [],
  }
}

/** True when `latest` is a version ahead of `current`. Build metadata is ignored; a pre-release is behind its release. */
export const newer = (latest: string, current: string) => {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  for (let i = 0; i < Math.max(a.main.length, b.main.length); i++) {
    const delta = (a.main[i] ?? 0) - (b.main[i] ?? 0)
    if (delta !== 0) return delta > 0
  }
  if (!a.pre.length || !b.pre.length) return !a.pre.length && b.pre.length > 0
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const left = a.pre[i]
    const right = b.pre[i]
    if (left === undefined) return false
    if (right === undefined) return true
    if (left === right) continue
    if (typeof left === "number" && typeof right === "number") return left > right
    if (typeof left === "number") return false
    if (typeof right === "number") return true
    return left > right
  }
  return false
}

/* ---------- opencode.jsonc ---------- */

// Comments and strings are skipped so the scanner never trips on a URL or a quote in a comment.
export function stripJsonc(src: string): string {
  let out = ""
  for (let i = 0; i < src.length; ) {
    const c = src[i]
    if (c === '"') {
      let j = i + 1
      while (j < src.length) {
        if (src[j] === "\\") j += 2
        else if (src[j] === '"') {
          j++
          break
        } else j++
      }
      out += src.slice(i, j)
      i = j
      continue
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++
      continue
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2)
      i = end < 0 ? src.length : end + 2
      continue
    }
    out += c
    i++
  }
  return out
}

export function pluginsOf(src: string): unknown[] {
  try {
    const config = JSON.parse(stripJsonc(src))
    return Array.isArray(config?.plugins) ? config.plugins : []
  } catch {
    return []
  }
}

/** Bounds of the `plugins` array literal, `[` through `]`. */
export function arraySpan(src: string, key = "plugins"): { open: number; close: number } | null {
  const keyAt = new RegExp(`"${key}"\\s*:`).exec(src)
  if (!keyAt) return null
  const open = src.indexOf("[", keyAt.index + keyAt[0].length)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < src.length; ) {
    const c = src[i]
    if (c === '"') {
      let j = i + 1
      while (j < src.length) {
        if (src[j] === "\\") j += 2
        else if (src[j] === '"') {
          j++
          break
        } else j++
      }
      i = j
      continue
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++
      continue
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2)
      i = end < 0 ? src.length : end + 2
      continue
    }
    if (c === "[") depth++
    else if (c === "]" && --depth === 0) return { open, close: i }
    i++
  }
  return null
}

const lineIndent = (src: string, at: number) => src.slice(src.lastIndexOf("\n", at - 1) + 1, at).match(/^[ \t]*/)?.[0] ?? ""

export function addEntry(src: string, entry: string): string {
  const span = arraySpan(src)
  if (!span) throw new Error("err.configNoPlugins")
  const literal = JSON.stringify(entry)
  const body = src.slice(span.open + 1, span.close)
  const head = src.slice(0, span.close).replace(/\s+$/, "")
  if (!body.includes("\n")) return head + (head.endsWith("[") || head.endsWith(",") ? "" : ", ") + literal + src.slice(span.close)
  // A "-id" entry only disables a plugin that loads before it, so new entries go last.
  const entryIndent = /^\n([ \t]*)\S/.exec(body)?.[1] ?? `${lineIndent(src, span.close)}  `
  const comma = head.endsWith("[") || head.endsWith(",") ? "" : ","
  return head + comma + `\n${entryIndent}${literal}\n${lineIndent(src, span.close)}` + src.slice(span.close)
}

export function removeEntry(src: string, entry: string): string {
  const span = arraySpan(src)
  if (!span) throw new Error("err.configNoPlugins")
  const literal = JSON.stringify(entry)
  const at = src.indexOf(literal, span.open)
  if (at < 0 || at > span.close) return src
  const end = at + literal.length
  const lineStart = src.lastIndexOf("\n", at - 1) + 1
  const lineEnd = src.indexOf("\n", end)
  const head = src.slice(lineStart, at).trim()
  const tail = (lineEnd < 0 ? src.slice(end) : src.slice(end, lineEnd)).trim()
  // A line holding nothing but the entry goes as a whole, which keeps the file's shape.
  if (head === "" && (tail === "" || tail === ",") && lineStart > 0 && lineEnd > 0)
    // Dropping the last element would leave the previous line's comma dangling before `]`.
    return (src.slice(0, lineStart) + src.slice(lineEnd + 1)).replace(/([ \t]*),([ \t]*\n[ \t]*\])/, "$1$2")
  const comma = src.slice(span.open, at).match(/,\s*$/)
  if (comma) return src.slice(0, span.open + comma.index!) + src.slice(end)
  const after = src.slice(end).match(/^\s*,\s*/)
  return after ? src.slice(0, at) + src.slice(end + after[0].length) : src.slice(0, at) + src.slice(end)
}

/** What a search reads. `label` is the human category name, added only for the index. */
export type Searchable = {
  title: string
  name: string
  description: string
  descriptionZh: string
  keywords: string
  label: string
  labelZh: string
}

/**
 * Fuzzy match, best hit first, with the same key weights and tolerance OpenDock's own site uses. A plain substring
 * test missed typos, extra words and the order of words, and it left results ordered by popularity rather than by
 * how well they matched. Both languages are indexed, so an English query and a Chinese one both land. Built per
 * query: ~20ms for the whole catalog is cheaper than keeping a stale index.
 */
export function search<T extends Searchable>(items: T[], query: string): T[] {
  const fuse = new Fuse(items, {
    keys: [
      { name: "title", weight: 3 },
      { name: "name", weight: 3 },
      { name: "description", weight: 2 },
      { name: "descriptionZh", weight: 2 },
      { name: "label", weight: 2 },
      { name: "labelZh", weight: 2 },
      { name: "keywords", weight: 1.5 },
    ],
    threshold: 0.35,
    ignoreLocation: true,
    minMatchCharLength: 2,
  })
  return fuse.search(query).map((hit) => hit.item)
}

/* ---------- sorting and filtering ---------- */

export type SortField = "score" | "downloads" | "stars" | "recent"
export type SortDir = "asc" | "desc"

/** The numbers a sort reads; every row has all of them, so a missing one never reorders the list. */
export type Sortable = { score: number; downloads: number; stars: number; pushedAt: number }

const sortValue = (row: Sortable, field: SortField) =>
  field === "downloads" ? row.downloads : field === "stars" ? row.stars : field === "recent" ? row.pushedAt : row.score

/** A stable sort: equal values keep the catalog's own order instead of shuffling between refreshes. */
export function sortRows<T extends Sortable>(rows: T[], field: SortField, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1
  return [...rows].sort((a, b) => (sortValue(a, field) - sortValue(b, field)) * sign)
}

export type Filterable = {
  category: string
  health: string
  opencode: string | null
  surfaces: string[]
  pushedAt: number
  stars: number
  name: string
}

/** A plugin with no server or GUI surface extends the terminal UI only, which the desktop app does not render. */
export const desktop = (surfaces: string[]) => surfaces.includes("server") || surfaces.includes("gui")

export type Filters = {
  category: string | null
  health: string | null
  /** `v2` and `v1` mean "runs on that host version", `none` means "declares nothing". */
  opencode: string | null
  days: number | null
  minStars: number | null
  /** Package names to keep out of the list: the hidden ones, and everything but the favorites when that tab is open. */
  hidden: string[]
  only: string[] | null
}

/** Whole days, like the site: a date is in the window when its own day is, whatever the clock time now. */
/**
 * `v2` is what the page calls "runs here": a plugin for this API version that also has something the desktop app can
 * load. The catalog's `opencode` field alone says nothing about that — a TUI-only sidebar declares v2 and still does
 * nothing in this app.
 */
export function matches(entry: Filterable, filter: Filters, now = Date.now()): boolean {
  if (filter.category && entry.category !== filter.category) return false
  if (filter.health && entry.health !== filter.health) return false
  if (filter.opencode === "v2" && (entry.opencode !== "v2" && entry.opencode !== "both")) return false
  if (filter.opencode === "v2" && !desktop(entry.surfaces)) return false
  if (filter.opencode === "v1" && entry.opencode !== "v1" && entry.opencode !== "both") return false
  if (filter.opencode === "none" && entry.opencode !== null) return false
  if (filter.days && entry.pushedAt < Math.floor(now / 86_400_000) * 86_400_000 - filter.days * 86_400_000) return false
  if (filter.minStars && entry.stars < filter.minStars) return false
  if (filter.hidden.includes(entry.name)) return false
  if (filter.only && !filter.only.includes(entry.name)) return false
  return true
}
