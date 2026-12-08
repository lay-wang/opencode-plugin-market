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
