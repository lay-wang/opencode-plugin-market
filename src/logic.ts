import Fuse from "fuse.js"

/** Scope of an npm name: "@scope/name" -> "@scope", "name" -> "". */
export const scopeOf = (name: string) => (name.startsWith("@") ? name.split("/")[0] : "")

/** Name with the scope and an `opencode-` prefix removed. */
export const core = (name: string) => name.replace(/^@[^/]+\//, "").replace(/^opencode-/, "")

/** The package part of a spec: `@scope/name@1.2.3` becomes `@scope/name`. */
export const bareSpec = (spec: string) => spec.replace(/@[^@/]*$/, "")

/**
 * A `-id` line may spell the plugin as the id the runtime gave it (`-tavily`), as the package (`-opencode-tavily`),
 * or with a version (`-@scope/thing@1.2.3`), while the package line may use any of those too. One index, every
 * spelling, so the two can be paired without guessing which one the writer chose.
 */
export function disableIndex(specs: readonly string[]): Map<string, string> {
  const index = new Map<string, string>()
  for (const line of specs) {
    if (!line.startsWith("-")) continue
    const inner = line.slice(1)
    index.set(inner, line)
    index.set(bareSpec(inner), line)
    index.set(core(bareSpec(inner)), line)
  }
  return index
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

/**
 * Server errors are `err.*` keys, sometimes followed by detail from the tool that failed (`err.catalogFailed HTTP 500`).
 * Anything else is raw output from the CLI and is shown as it came.
 */
export const errorText = (text: string, t: (key: string) => string) => {
  if (!text.startsWith("err.")) return text
  const [key, ...rest] = text.split(" ")
  return [t(key), ...rest].join(" ")
}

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
  if (!span) throw new Error("配置文件里找不到 plugins 数组")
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
  if (!span) throw new Error("配置文件里找不到 plugins 数组")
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
