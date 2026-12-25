import Fuse from "fuse.js"

/** Name with the scope and an `opencode-` prefix removed. */
export const core = (name: string) => name.replace(/^@[^/]+\//, "").replace(/^opencode-/, "")

/** The package part of a spec: `@scope/name@1.2.3` becomes `@scope/name`. */
export const bareSpec = (spec: string) => spec.replace(/@[^@/]*$/, "")

/**
 * Pairs `-id` lines with the package they disable. Exact names are tried first (with versions dropped, so
 * `-@scope/thing@1.2.3` pairs with `@scope/thing`); only then the runtime shorthand (`-tavily` for
 * `opencode-tavily`), and only when exactly one active package in the whole config has that core name.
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

/** Package names identify plugins exactly; `opencode-foo` and `foo` are different packages. */
export const samePackage = (a: string, b: string) => a === b
/** A bare npm package name (optionally scoped), without a version or CLI prefix. */
export const validPackageName = (name: string) => /^(@[\w.-]+\/)?[\w.-]+$/.test(name)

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

const stringEnd = (src: string, start: number) => {
  let j = start + 1
  while (j < src.length) {
    if (src[j] === "\\") j += 2
    else if (src[j] === '"') return j + 1
    else j++
  }
  return src.length
}

const skipTrivia = (src: string, start: number) => {
  let i = start
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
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
    break
  }
  return i
}

// Comments and strings are skipped, and trailing commas are dropped, so JSON.parse matches what the editor accepts.
export function stripJsonc(src: string): string {
  let out = ""
  for (let i = 0; i < src.length; ) {
    const c = src[i]
    if (c === '"') {
      const j = stringEnd(src, i)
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
  let clean = ""
  for (let i = 0; i < out.length; ) {
    const c = out[i]
    if (c === '"') {
      const j = stringEnd(out, i)
      clean += out.slice(i, j)
      i = j
      continue
    }
    if (c === ",") {
      let j = i + 1
      while (j < out.length && /\s/.test(out[j])) j++
      if (out[j] === "}" || out[j] === "]") {
        i++
        continue
      }
    }
    clean += c
    i++
  }
  return clean.replace(/^\uFEFF/, "")
}

export function pluginsOf(src: string): unknown[] {
  try {
    const config = JSON.parse(stripJsonc(src))
    return Array.isArray(config?.plugins) ? config.plugins : []
  } catch {
    return []
  }
}

// Finds the top-level `"key":` token, skipping strings and comments. Returns the index just after the colon.
const findKey = (src: string, key: string): number => {
  const literal = JSON.stringify(key)
  let depth = 0
  for (let i = 0; i < src.length; ) {
    const c = src[i]
    if (c === '"') {
      const j = stringEnd(src, i)
      if (depth === 1 && src.slice(i, j) === literal) {
        const at = skipTrivia(src, j)
        if (src[at] === ":") return at + 1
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
    if (c === "{") depth++
    else if (c === "}") depth--
    i++
  }
  return -1
}

/** Bounds of the `plugins` array literal, `[` through `]`. */
export function arraySpan(src: string, key = "plugins"): { open: number; close: number } | null {
  const after = findKey(src, key)
  if (after < 0) return null
  const open = skipTrivia(src, after)
  if (src[open] !== "[") return null
  let depth = 0
  for (let i = open; i < src.length; ) {
    const c = src[i]
    if (c === '"') {
      i = stringEnd(src, i)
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

// Last real token inside an array body, skipping whitespace, strings and comments.
const lastToken = (src: string, start: number, end: number): { end: number; char: string } | null => {
  let last: { end: number; char: string } | null = null
  for (let i = start; i < end; ) {
    const c = src[i]
    if (c === '"') {
      const j = Math.min(stringEnd(src, i), end)
      last = { end: j, char: '"' }
      i = j
      continue
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < end && src[i] !== "\n") i++
      continue
    }
    if (c === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2)
      i = close < 0 ? end : Math.min(close + 2, end)
      continue
    }
    if (/\s/.test(c)) {
      i++
      continue
    }
    last = { end: i + 1, char: c }
    i++
  }
  return last
}

export function addEntry(src: string, entry: string | Record<string, unknown>): string {
  const span = arraySpan(src)
  if (!span) throw new Error("err.configNoPlugins")
  const literal = JSON.stringify(entry)
  const body = src.slice(span.open + 1, span.close)
  const last = lastToken(src, span.open + 1, span.close)
  // The comma goes right after the last real value, never after a trailing comment.
  const prefix = last && last.char !== "," ? src.slice(0, last.end) + "," + src.slice(last.end, span.close) : src.slice(0, span.close)
  const head = prefix.replace(/\s+$/, "")
  if (!body.includes("\n")) {
    const gap = !last
      ? head.endsWith("[") ? "" : " "
      : last.char === "," && head.endsWith(",") ? "" : " "
    return head + gap + literal + src.slice(span.close)
  }
  // A "-id" entry only disables a plugin that loads before it, so new entries go last.
  const entryIndent = /^\n([ \t]*)\S/.exec(body)?.[1] ?? `${lineIndent(src, span.close)}  `
  return head + `\n${entryIndent}${literal}\n${lineIndent(src, span.close)}` + src.slice(span.close)
}

function removeRange(src: string, at: number, end: number): string {
  const span = arraySpan(src)
  if (!span) throw new Error("err.configNoPlugins")
  const lineStart = src.lastIndexOf("\n", at - 1) + 1
  const lineEnd = src.indexOf("\n", end)
  const head = src.slice(lineStart, at).trim()
  const tail = (lineEnd < 0 ? src.slice(end) : src.slice(end, lineEnd)).trim()
  // A line holding nothing but the entry goes as a whole, which keeps the file's shape.
  if (head === "" && (tail === "" || tail === ",") && lineStart > 0 && lineEnd > 0) {
    const out = src.slice(0, lineStart) + src.slice(lineEnd + 1)
    const close = span.close - (lineEnd + 1 - lineStart)
    // Removing the last element also drops its dangling comma, even with a comment between it and `]`.
    if (lastToken(out, lineStart, close)) return out
    const prev = lastToken(out, span.open + 1, lineStart)
    return prev && prev.char === "," ? out.slice(0, prev.end - 1) + out.slice(prev.end) : out
  }
  const before = src.slice(span.open, at).match(/,\s*$/)
  if (before) return src.slice(0, span.open + before.index!) + src.slice(end)
  const after = src.slice(end).match(/^\s*,\s*/)
  return after ? src.slice(0, at) + src.slice(end + after[0].length) : src.slice(0, at) + src.slice(end)
}

/** The spec an entries-array element stands for: a string, or `{ package }` in the object form. */
export const entrySpec = (value: unknown): string =>
  typeof value === "string"
    ? value
    : typeof (value as { package?: unknown })?.package === "string"
      ? (value as { package: string }).package
      : ""

export type PluginsElement = { start: number; end: number; value: unknown }

/** Top-level elements of `plugins[]`, strings and `{ package }` objects alike, with their source bounds. */
export function pluginsElements(src: string): PluginsElement[] {
  const span = arraySpan(src)
  if (!span) throw new Error("err.configNoPlugins")
  const out: PluginsElement[] = []
  let i = span.open + 1
  while (i < span.close) {
    i = skipTrivia(src, i)
    if (i >= span.close) break
    if (src[i] === ",") {
      i++
      continue
    }
    const start = i
    if (src[i] === '"') {
      const end = Math.min(stringEnd(src, i), span.close)
      let value: unknown
      try {
        value = JSON.parse(src.slice(start, end))
      } catch {}
      out.push({ start, end, value })
      i = end
      continue
    }
    if (src[i] === "{" || src[i] === "[") {
      let depth = 0
      let j = i
      while (j < span.close) {
        const c = src[j]
        if (c === '"') {
          j = stringEnd(src, j)
          continue
        }
        if (c === "/" && src[j + 1] === "/") {
          while (j < span.close && src[j] !== "\n") j++
          continue
        }
        if (c === "/" && src[j + 1] === "*") {
          const close = src.indexOf("*/", j + 2)
          j = close < 0 ? span.close : close + 2
          continue
        }
        if (c === "{" || c === "[") depth++
        else if ((c === "}" || c === "]") && --depth === 0) {
          j++
          break
        }
        j++
      }
      let value: unknown
      try {
        value = JSON.parse(stripJsonc(src.slice(start, j)))
      } catch {}
      out.push({ start, end: j, value })
      i = j
      continue
    }
    // An unexpected scalar token: leave it alone and move on.
    while (i < span.close && src[i] !== ",") i++
  }
  return out
}

/** Removes every `plugins[]` element the predicate accepts, in either entry form. */
export function removePluginEntries(src: string, match: (entry: unknown) => boolean): string {
  let out = src
  for (const hit of pluginsElements(src).filter((element) => match(element.value)).reverse()) {
    out = removeRange(out, hit.start, hit.end)
  }
  return out
}

/** Re-points matching entries at `next`; object entries keep their other keys, such as options. */
export function retargetPluginEntries(src: string, match: (entry: unknown) => boolean, next: string): string {
  let out = src
  for (const hit of pluginsElements(src).filter((element) => match(element.value)).reverse()) {
    const value = hit.value
    const replacement =
      value && typeof value === "object" && !Array.isArray(value)
        ? JSON.stringify({ ...(value as Record<string, unknown>), package: next })
        : JSON.stringify(next)
    out = out.slice(0, hit.start) + replacement + out.slice(hit.end)
  }
  return out
}

export function removeEntry(src: string, entry: string): string {
  const span = arraySpan(src)
  if (!span) throw new Error("err.configNoPlugins")
  const literal = JSON.stringify(entry)
  let at = -1
  // Only a real string token inside the array counts; a comment mentioning the same text is left alone.
  for (let i = span.open + 1; i < span.close; ) {
    const c = src[i]
    if (c === "/" && src[i + 1] === "/") {
      while (i < span.close && src[i] !== "\n") i++
      continue
    }
    if (c === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2)
      i = close < 0 ? span.close : Math.min(close + 2, span.close)
      continue
    }
    if (c === '"') {
      const j = Math.min(stringEnd(src, i), span.close)
      if (src.slice(i, j) === literal) {
        at = i
        break
      }
      i = j
      continue
    }
    i++
  }
  if (at < 0) return src
  return removeRange(src, at, at + literal.length)
}

/** What a search reads. `label` is the human category name, added only for the index. */
export type Searchable = {
  title: string
  name: string
  description: string
  descriptionZh: string
  label: string
  labelZh: string
  stars?: number
  downloads?: number
}

const normalizeText = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim()

// Short ASCII terms need word boundaries so `git` does not match every `github` and `digit`; longer terms and CJK
// stay substring matches (which is also how Chinese has no word spaces).
const hasTerm = (text: string, term: string) => {
  if (!term) return false
  if (/^[a-z0-9_-]{1,3}$/.test(term)) return new RegExp(`(^|[^a-z0-9])${term}([^a-z0-9]|$)`).test(text)
  return text.includes(term)
}

const termScore = (fields: string[], query: string, tokens: string[]) => {
  let best = 0
  for (const field of fields) {
    const text = normalizeText(field)
    if (!text) continue
    if (query.includes(" ") ? text.includes(query) : hasTerm(text, query)) best = Math.max(best, 1)
    else if (tokens.length > 1 && tokens.every((token) => hasTerm(text, token))) best = Math.max(best, 0.9)
    else if (tokens.some((token) => hasTerm(text, token))) best = Math.max(best, 0.7)
  }
  return best
}

const qualityFactor = (item: Searchable) => {
  const stars = Math.log10(Math.max(0, item.stars ?? 0) + 10)
  const downloads = Math.log10(Math.max(0, item.downloads ?? 0) + 10)
  return 1 + 0.35 * Math.min(1, (stars + downloads) / 12)
}

const bySearchScore = (left: { item: Searchable; score: number }, right: { item: Searchable; score: number }) =>
  right.score - left.score ||
  (right.item.stars ?? 0) - (left.item.stars ?? 0) ||
  (right.item.downloads ?? 0) - (left.item.downloads ?? 0) ||
  left.item.name.localeCompare(right.item.name)

/**
 * Tiered relevance × quality search. Exact/term matches in title/name outrank description/category matches, while
 * popularity breaks ties (and nudges close matches) instead of letting a name-only match lose to a famous unrelated
 * package. Fuzzy matching is a fallback only for queries with no exact matches, so short queries do not explode.
 */
export function search<T extends Searchable>(items: T[], query: string): T[] {
  const needle = normalizeText(query)
  if (!needle) return []
  const tokens = needle.split(" ").filter(Boolean)
  const scored: Array<{ item: T; score: number }> = []
  for (const item of items) {
    const primary = termScore([item.title, item.name], needle, tokens)
    const secondary = termScore([item.description, item.descriptionZh, item.label, item.labelZh], needle, tokens)
    const relevance = Math.max(primary, secondary * 0.75)
    if (relevance > 0) scored.push({ item, score: relevance * qualityFactor(item) })
  }
  if (scored.length) {
    return scored.sort(bySearchScore).map((hit) => hit.item)
  }
  // Short queries have too many accidental fuzzy matches (for example `gi` hit 2,625 of 4,103 entries).
  if (needle.length < 3) return []
  const fuse = new Fuse(items, {
    keys: [
      { name: "title", weight: 3 },
      { name: "name", weight: 3 },
      { name: "description", weight: 2 },
      { name: "descriptionZh", weight: 2 },
      { name: "label", weight: 1.5 },
      { name: "labelZh", weight: 1.5 },
    ],
    threshold: 0.25,
    ignoreLocation: true,
    minMatchCharLength: 2,
    includeScore: true,
  })
  return fuse
    .search(needle)
    .map((hit) => ({ item: hit.item, score: (1 - (hit.score ?? 1)) * qualityFactor(hit.item) }))
    .sort(bySearchScore)
    .slice(0, 20)
    .map((hit) => hit.item)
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

/** True when a package's exports offer only the terminal UI, so it belongs in `cli.json` rather than opencode.jsonc. */
export function tuiOnlyExports(exports: unknown): boolean {
  if (!exports || typeof exports !== "object" || Array.isArray(exports)) return false
  const keys = Object.keys(exports as Record<string, unknown>)
  const hasTui = keys.includes("./tui")
  const hasServer = keys.some((key) => key === "." || key === "./server" || key === "./gui-experimental")
  return hasTui && !hasServer
}

export type Filters = {
  category: string | null
  health: string | null
  /** `v2` is desktop-capable, `v1`/`both`/`none` are API declarations, and `tui` is terminal-UI capable. */
  opencode: string | null
  days: number | null
  minStars: number | null
  /** Package names to keep out of the list: the hidden ones, and everything but the favorites when that tab is open. */
  hidden: string[]
  only: string[] | null
}

/**
 * Whole days, like the site. `v2` is what the page calls "runs here": this API version plus a surface the desktop app
 * can load; the catalog's `opencode` field alone says nothing about TUI-only plugins.
 */
export function matches(entry: Filterable, filter: Filters, now = Date.now()): boolean {
  if (filter.category && entry.category !== filter.category) return false
  if (filter.health && entry.health !== filter.health) return false
  if (filter.opencode === "v2" && (entry.opencode !== "v2" && entry.opencode !== "both")) return false
  if (filter.opencode === "v2" && !desktop(entry.surfaces)) return false
  if (filter.opencode === "tui" && (entry.opencode !== "v2" && entry.opencode !== "both")) return false
  if (filter.opencode === "tui" && !entry.surfaces.includes("tui")) return false
  if (filter.opencode === "v1" && entry.opencode !== "v1" && entry.opencode !== "both") return false
  if (filter.opencode === "none" && entry.opencode !== null) return false
  if (filter.days && entry.pushedAt < Math.floor(now / 86_400_000) * 86_400_000 - filter.days * 86_400_000) return false
  if (filter.minStars && entry.stars < filter.minStars) return false
  if (filter.hidden.includes(entry.name)) return false
  if (filter.only && !filter.only.includes(entry.name)) return false
  return true
}

/* ---------- README preview images ---------- */

const decodeEntities = (text: string) =>
  text
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")

const GITHUB_IMAGE_HOSTS = new Set(["raw.githubusercontent.com", "user-images.githubusercontent.com", "camo.githubusercontent.com", "github.com"])

const resolveImageUrl = (src: string, owner: string, repo: string): string | null => {
  let value = decodeEntities(src).trim()
  if (!value || value.startsWith("#") || /^data:/i.test(value)) return null
  if (value.startsWith("//")) value = `https:${value}`
  let url: URL
  try {
    if (/^https?:\/\//i.test(value)) url = new URL(value)
    else {
      const base = `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/`
      url = new URL(value.replace(/^\/+/, ""), base)
    }
    if (url.protocol === "http:") url.protocol = "https:"
    if (url.protocol !== "https:") return null
    if (url.hostname === "github.com") {
      const parts = url.pathname.split("/").filter(Boolean)
      if (parts.length >= 5 && (parts[2] === "blob" || parts[2] === "raw")) {
        url = new URL(`https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/${parts.slice(3).join("/")}`)
      }
    }
  } catch {
    return null
  }
  if (url.username || url.password || !GITHUB_IMAGE_HOSTS.has(url.hostname.toLowerCase())) return null
  url.hash = ""
  return url.toString()
}

const decorationRegex = /(^|[^a-z])(badge|badges|shield|shields|logo|logos|icon|icons|favicon|avatar|emoji|sprite)([^a-z]|$)/i

const imagePath = (url: string) => {
  try {
    const parsed = new URL(url)
    let path = parsed.pathname.toLowerCase()
    const head = path.indexOf("/head/")
    if (head >= 0) path = path.slice(head + 6)
    return { host: parsed.hostname.toLowerCase(), path }
  } catch {
    return { host: "", path: "" }
  }
}

/** Badges, shields and logos are not screenshots; only content images become previews. */
const isDecorationImage = (url: string, alt: string) => {
  const { host, path } = imagePath(url)
  if (!host) return true
  if (path.endsWith(".svg")) return true
  if (
    /(shields\.io|badgen\.net|badge\.fury\.io|codecov\.io|coveralls\.io|travis-ci\.|circleci\.com|david-dm\.org|snyk\.io|bundlephobia\.com|packagephobia\.com|nodei\.co|trendshift\.io)/i.test(
      host,
    )
  )
    return true
  if (host === "github.com" && /\/(actions\/workflows|workflows)\//i.test(path)) return true
  if (host === "raw.githubusercontent.com" && /\/actions\/workflows\//i.test(path)) return true
  return decorationRegex.test(`${path} ${alt}`)
}

type ReadmeImage = {
  url: string
  alt: string
  title: string
  heading: string
  nearby: string
  index: number
  order: number
  width: number | null
  height: number | null
}

const cleanReadme = (readme: string): string => {
  const kept: string[] = []
  let fence: string | null = null
  for (const line of readme.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(```+|~~~+)/)
    if (marker) {
      if (!fence) fence = marker[1][0]
      else if (fence === marker[1][0]) fence = null
      kept.push("")
      continue
    }
    kept.push(fence ? "" : line.replace(/`[^`]*`/g, " "))
  }
  return kept.join("\n").replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "))
}

const scanReadmeImages = (readme: string, owner: string, repo: string): ReadmeImage[] => {
  if (!readme || !owner || !repo) return []
  const text = cleanReadme(readme)
  const references = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const ref = line.match(/^\s{0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/i)
    if (ref) references.set(ref[1].trim().toLowerCase(), ref[2])
  }
  const headings: Array<{ index: number; title: string }> = []
  for (const match of text.matchAll(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)) {
    headings.push({ index: match.index ?? 0, title: match[2].trim() })
  }
  const headingAt = (index: number) => {
    let current = ""
    for (const heading of headings) {
      if (heading.index > index) break
      current = heading.title
    }
    return current
  }
  const attr = (attrs: string, name: string) => {
    const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs)
    return match ? match[1] ?? match[2] ?? match[3] ?? "" : ""
  }
  const number = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : null)
  const out: ReadmeImage[] = []
  let order = 0
  const add = (
    raw: string,
    alt: string,
    title: string,
    index: number,
    nearby: string,
    width: number | null = null,
    height: number | null = null,
  ) => {
    const url = resolveImageUrl(raw, owner, repo)
    if (!url) return
    out.push({ url, alt, title, heading: headingAt(index), nearby, index, order, width, height })
    order++
  }
  const pattern =
    /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*\)|!\[([^\]]*)\]\[([^\]]*)\]|<img\b([^>]*)>/gi
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    const nearby = text.slice(Math.max(0, index - 100), Math.min(text.length, index + match[0].length + 100))
    if (match[9] !== undefined) {
      const attrs = match[9]
      add(
        attr(attrs, "src"),
        attr(attrs, "alt"),
        attr(attrs, "title"),
        index,
        nearby,
        number(attr(attrs, "width")),
        number(attr(attrs, "height")),
      )
      continue
    }
    if (match[7] !== undefined) {
      const key = (match[8] || match[7]).trim().toLowerCase()
      const ref = references.get(key)
      if (ref) add(ref, match[7], "", index, nearby)
      continue
    }
    add(match[2] ?? match[3] ?? "", match[1] ?? "", match[4] ?? match[5] ?? match[6] ?? "", index, nearby)
  }
  return out
}

/**
 * Image sources from a README, in document order: Markdown inline/reference images and HTML `<img>`, with relative
 * paths resolved against the repository's default branch. Badges, shields, logos and unsafe hosts are dropped.
 */
export function readmeImageCandidates(readme: string, owner: string, repo: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const image of scanReadmeImages(readme, owner, repo)) {
    if (isDecorationImage(image.url, image.alt) || seen.has(image.url)) continue
    seen.add(image.url)
    out.push(image.url)
  }
  return out
}

// dsh-market's README screenshot selection wording, extended for our catalog. Preview media should show the product;
// banners, charts, diagrams, badges, logos and tiny icons are never chosen as previews.
const nonPreviewToken =
  /(^|[^a-z0-9])(banner|banners|hero|cover|coverimage|waitlist|promo|promotion|sponsor|sponsors|wordmark|chart|charts|graph|graphs|plot|plots|benchmark|benchmarks|diagram|diagrams|architecture|flow|flows|flowchart|flowcharts|uml|star-history|starhistory|social|opengraph|tracking|pixel|pixels|tests?|test-results?|coverage)([^a-z0-9]|$)/i

const PREVIEW_WORDS = /(?:preview|screen[ -]?shots?|shots?|demo|showcase|gallery|theme|skin|appearance|效果|预览|截图|演示|展示|界面|主题|皮肤)/iu
const FULL_PREVIEW_WORDS = /(?:full|overview|home|main|conversation|chat|workspace|dashboard|完整|主页|首页|全景|主界面)/iu
const PARTIAL_PREVIEW_WORDS = /(?:settings?|panel|dialog|modal|picker|menu|controls?|fragment|crop|detail|配置|设置|面板|弹窗|局部|细节)/iu
const NON_PREVIEW_WORDS =
  /(?:badge|shield|logo|icon|avatar|sponsor|donat|fund|qr(?:code)?|wechat|qq(?:group)?|npm|build|coverage|license|status|button|favicon|徽章|图标|头像|赞助|捐赠|二维码|微信|交流群)/iu

/** Score from declared or measured dimensions: a preview should look like a complete landscape interface. */
export function previewDimensionScore(width: number, height: number): number | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const ratio = width / height
  const area = width * height
  if (width < 280 || height < 150 || area < 48_000 || ratio < 1.05 || ratio > 3.2) return null
  let score = Math.min(28, Math.round(area / 4_000))
  if (ratio >= 1.35 && ratio <= 2.05) score += 48
  else if (ratio >= 1.18 && ratio <= 2.4) score += 28
  else score += 8
  if (width >= 320 && height >= 180) score += 14
  return score
}

const previewScore = (image: ReadmeImage): number => {
  const { path } = imagePath(image.url)
  const label = `${image.alt} ${image.title}`
  let score = 20 + Math.max(0, 8 - image.order)
  if (PREVIEW_WORDS.test(label)) score += 55
  if (PREVIEW_WORDS.test(path)) score += 40
  if (PREVIEW_WORDS.test(image.heading)) score += 32
  if (PREVIEW_WORDS.test(image.nearby)) score += 12
  if (FULL_PREVIEW_WORDS.test(`${label} ${path}`)) score += 35
  if (PARTIAL_PREVIEW_WORDS.test(`${label} ${path}`)) score -= 30
  if (NON_PREVIEW_WORDS.test(label)) score -= 140
  if (NON_PREVIEW_WORDS.test(path)) score -= 120
  if (NON_PREVIEW_WORDS.test(image.heading)) score -= 55
  if (NON_PREVIEW_WORDS.test(image.nearby)) score -= 18
  if (image.index < 500 && !PREVIEW_WORDS.test(`${label} ${path} ${image.heading}`)) score -= 20
  if (image.width !== null && image.height !== null) {
    score += previewDimensionScore(image.width, image.height) ?? -500
  } else if ((image.width ?? image.height ?? Number.POSITIVE_INFINITY) < 240) {
    score -= 100
  }
  return score
}

/**
 * Preview candidates from a README, best first: real screenshots/demos beat decorative banners, charts and diagrams.
 * Returns an empty list when the repository shows no usable preview image.
 */
export function rankReadmeImages(readme: string, owner: string, repo: string): string[] {
  const seen = new Set<string>()
  const scored: Array<{ url: string; score: number; order: number }> = []
  for (const image of scanReadmeImages(readme, owner, repo)) {
    if (isDecorationImage(image.url, image.alt) || seen.has(image.url)) continue
    const { path } = imagePath(image.url)
    if (nonPreviewToken.test(path)) continue
    if (/(^|[^a-z])(numbers|benchmarks?|performance|architecture|diagrams?|credits|sponsors?|contributing|license|installation|setup)([^a-z]|$)/i.test(image.heading)) continue
    const score = previewScore(image)
    if (score < 20) continue
    seen.add(image.url)
    scored.push({ url: image.url, score, order: image.order })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, 6)
    .map((item) => item.url)
}
