import { Plugin } from "@opencode/plugin"
import { Market } from "./rpc.ts"
import { addEntry, arraySpan, bareSpec, cacheSlot, core, desktop, entrySpec, localSpec, matches, newer, pairDisabled, pluginsOf, rankReadmeImages, removeEntry, removePluginEntries, retargetPluginEntries, samePackage, search, sortRows, tuiOnlyExports } from "./logic.ts"
import type { Filters, SortDir, SortField } from "./logic.ts"
import fs from "node:fs/promises"
import { execFile, spawn } from "node:child_process"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

const SELF = "plugin-market"
// The site is database-backed now and serves its catalog from here. The repo's src/data/plugins.json that this used
// to read stopped being refreshed on 2026-11-29, so it still called every package by its old version and category.
const CATALOG = "https://www.opendock.net/api/v1/catalog"
const NPM_SEARCH = "https://registry.npmjs.org/-/v1/search"
const CACHE_MS = 12 * 60 * 60 * 1000
const CATALOG_RETRY_MS = 5 * 60 * 1000
// Bump when the shape of a cached entry changes, so an old cache is refetched instead of read.
const CACHE_V = 7

const configDir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode")
const cachePath = join(configDir, SELF, ".catalog.json")
// CLI-only (TUI) plugins are listed here instead of opencode.jsonc, as OpenCode loads them in the terminal client.
const cliPath = join(configDir, "cli.json")

type Entry = {
  name: string
  title: string
  version: string
  owner: string
  avatar: string | null
  description: string
  descriptionZh: string
  stars: number
  downloads: number
  score: number
  category: string
  label: string
  labelZh: string
  opencode: string | null
  surfaces: string[]
  tuiOnly: boolean
  health: string
  /** The last commit, in ms. The only date the API publishes; there is no "first seen" one. */
  pushedAt: number
  keywords: string
  offCatalog?: boolean
}

type Category = { id: string; label: string; labelZh: string; count: number }

type Catalog = {
  at: number
  items: Entry[]
  categories: Category[]
  /** False when the Chinese catalog request failed and descriptions are English-only; retry sooner. */
  zhReady?: boolean
}

type ToggleRow = {
  id: string
  /** The exact entry in `plugins[]`, with the leading "-" when the plugin is switched off. */
  spec: string
  label: string
  version: string | null
  description: string
  enabled: boolean
  status: "active" | "failed" | "off"
  error: string | null
  toggleable: boolean
}

type SkillRow = {
  id: string
  name: string
  description: string
  source: "file" | "plugin" | "builtin"
}

type Filter = {
  query: string
  installed: boolean
  category: string | null
  health: string | null
  opencode: string | null
  days: number | null
  minStars: number | null
  sort: SortField
  dir: SortDir
  hidden: string[]
  only: string[] | null
  offset: number
  limit: number
  refresh: boolean
}

/** Only for a category id the snapshot does not name, which happens when it adds one before its labels. */
const CATEGORY_LABELS: Record<string, string> = {
  auth: "Auth & Credentials",
  memory: "Memory & Context",
  mcp: "MCP",
  git: "Git",
  agents: "Agents",
  tools: "Tools & Commands",
  lsp: "Code Intelligence",
  observability: "Observability",
  providers: "Model Providers",
  notify: "Notifications",
  ui: "Interface & Themes",
  infra: "Sandbox & Infrastructure",
  sandbox: "Sandbox & Infrastructure",
  testing: "Testing",
  other: "Other",
}

/* ---------- config, read and written ---------- */

/** The app merges both files, so a plugin may be listed in either one. `.jsonc` first, as it is the one people edit. */
const configPaths = async (): Promise<string[]> => {
  const paths: string[] = []
  for (const name of ["opencode.jsonc", "opencode.json"]) {
    const path = join(configDir, name)
    try {
      await fs.access(path)
      paths.push(path)
    } catch {}
  }
  return paths
}

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value && typeof value === "object")
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(",")}}`
  return JSON.stringify(value) ?? "null"
}

/**
 * Writes only when the edit parses back to exactly the intended array, and keeps the previous file as a backup.
 * An entry placed in the wrong spot, or a dropped bracket, would take every plugin with it.
 */
async function patchConfig(path: string, edit: (src: string) => string, expect: (before: unknown[]) => unknown[]): Promise<string | null> {
  const before = await fs.readFile(path, "utf8")
  const after = edit(before)
  if (after === before) return null
  const sorted = (entries: unknown[]) => entries.map(stable).sort()
  if (JSON.stringify(sorted(pluginsOf(after))) !== JSON.stringify(sorted(expect(pluginsOf(before)))))
    throw new Error("err.configInvalid")
  await fs.writeFile(`${path}.toggle-backup`, before)
  await fs.writeFile(path, after)
  return after
}

/** Where a new entry goes: the file that already lists plugins, so the two files do not drift apart. */
async function writeTarget(): Promise<string> {
  const paths = await configPaths()
  if (!paths.length) throw new Error("err.configMissing")
  for (const path of paths) if (pluginsOf(await fs.readFile(path, "utf8")).length) return path
  // A valid empty array beats a malformed file listed first.
  for (const path of paths) if (arraySpan(await fs.readFile(path, "utf8"))) return path
  return paths[0]
}

/** A TUI-only plugin has nowhere else to be listed; create cli.json when the user has none yet. */
async function cliTarget(): Promise<string> {
  try {
    await fs.access(cliPath)
  } catch {
    await fs.writeFile(cliPath, `${JSON.stringify({ $schema: "https://opencode.ai/v2/cli.json", plugins: [] }, null, 2)}\n`)
  }
  return cliPath
}

/** The strings an entries array lists, accepting both plain specs and `{ package }` objects. */
function entrySpecs(src: string): string[] {
  return pluginsOf(src).map(entrySpec).filter(Boolean)
}

type SavedConfig = { path: string; src: string }

async function readConfigs(includeCli = false): Promise<SavedConfig[]> {
  const saved: SavedConfig[] = []
  const paths = await configPaths()
  if (includeCli) {
    try {
      await fs.access(cliPath)
      paths.push(cliPath)
    } catch {}
  }
  for (const path of paths) saved.push({ path, src: await fs.readFile(path, "utf8") })
  return saved
}

/** Updates one entry without replacing the rest of the file; keeps the written text for a safe rollback. */
async function editConfig(
  written: Map<string, string>,
  path: string,
  edit: (src: string) => string,
  expect: (before: unknown[]) => unknown[],
): Promise<void> {
  const after = await patchConfig(path, edit, expect)
  if (after !== null) written.set(path, after)
}

/** Puts a file back only when it still holds exactly what this plugin wrote, so concurrent edits are not lost. */
async function rollbackConfigs(saved: SavedConfig[], written: Map<string, string>): Promise<void> {
  for (const item of saved) {
    const expected = written.get(item.path)
    if (expected === undefined) continue
    const current = await fs.readFile(item.path, "utf8").catch(() => undefined)
    if (current === expected) await fs.writeFile(item.path, item.src).catch(() => {})
  }
}

const removeOne = (entries: unknown[], spec: string): unknown[] => {
  const at = entries.indexOf(spec)
  return at < 0 ? entries : [...entries.slice(0, at), ...entries.slice(at + 1)]
}

/** The file an entry lives in, or null when the plugin is configured in neither. */
async function fileWith(spec: string): Promise<string | null> {
  for (const path of await configPaths()) {
    if ((pluginsOf(await fs.readFile(path, "utf8")) as unknown[]).includes(spec)) return path
  }
  return null
}

/** The file that lists a plugin by entry or by name, for a `-id` line that has to sit after it. */
async function fileListing(id: string): Promise<string> {
  for (const path of await configPaths()) {
    const entries = pluginsOf(await fs.readFile(path, "utf8")).map(String)
    if (entries.some((entry) => !entry.startsWith("-") && (bareSpec(entry) === id || bareSpec(entry).endsWith(`/${id}`) || bareSpec(entry).endsWith(`-${id}`)))) return path
  }
  return writeTarget()
}

/* ---------- npm versions ---------- */

type NpmMeta = { version: string | null; repo: string | null; tuiOnly: boolean; plugin: boolean; description: string }

const latestCache = new Map<string, NpmMeta & { at: number }>()
const LATEST_MS = 10 * 60 * 1000

/** The version pinned in a spec (`name@1.2.3`), or null for a bare or non-npm spec. */
const specVersion = (spec: string): string | null => {
  const name = bareSpec(spec)
  if (!name || localSpec(name)) return null
  const rest = spec.slice(name.length)
  return rest.startsWith("@") ? rest.slice(1) : null
}

/** `repository` from npm comes as a shorthand, a git URL or an object, depending on the package. */
const repoUrl = (value: unknown): string | null => {
  const url = typeof value === "string" ? value : (value as { url?: unknown } | undefined)?.url
  if (typeof url !== "string") return null
  const match = url.match(/(?:github\.com[/:]|^github:)([^/]+\/[^/#]+)/i) ?? url.match(/^([\w.-]+\/[\w.-]+?)(?:\.git)?$/)
  return match ? `https://github.com/${match[1].replace(/\.git$/, "")}` : null
}

async function npmInfo(name: string): Promise<NpmMeta> {
  const hit = latestCache.get(name)
  if (hit && Date.now() - hit.at < LATEST_MS) return hit
  let version: string | null = null
  let repo: string | null = null
  let tuiOnly = false
  let plugin = false
  let description = ""
  try {
    const res = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2F")}/latest`, { signal: AbortSignal.timeout(5000) })
    if (res.ok) {
      const body = (await res.json()) as {
        version?: unknown
        repository?: unknown
        exports?: unknown
        dependencies?: Record<string, unknown>
        peerDependencies?: Record<string, unknown>
        description?: unknown
        keywords?: unknown
      }
      if (typeof body.version === "string") version = body.version
      repo = repoUrl(body.repository)
      tuiOnly = tuiOnlyExports(body.exports)
      const deps = Object.keys({ ...body.dependencies, ...body.peerDependencies })
      const ex = body.exports && typeof body.exports === "object" ? Object.keys(body.exports as object) : []
      if (typeof body.description === "string") description = body.description
      // Some server plugins rely only on host hooks and carry no OpenCode dependency or TUI export.
      const words = `${name} ${description} ${Array.isArray(body.keywords) ? body.keywords.join(" ") : ""}`.toLowerCase()
      plugin =
        deps.includes("@opencode/plugin") ||
        deps.includes("@opencode-ai/plugin") ||
        ex.includes("./tui") ||
        ex.includes("./gui-experimental") ||
        /\bopencode[- ]plugin\b|\bplugin[- ]for[- ]opencode\b/.test(words)
    }
  } catch {}
  const next = { at: Date.now(), version, repo, tuiOnly, plugin, description }
  // Only a real answer is cached; a temporary lookup failure should be retried on the next check.
  if (version) latestCache.set(name, next)
  return next
}

const starsCache = new Map<string, { at: number; stars: number; ok: boolean }>()
const STARS_MS = 6 * 60 * 60 * 1000
const STARS_FAIL_MS = 10 * 60 * 1000
let starsPausedUntil = 0

/** GitHub stars for a repository URL; cached so repeat searches do not spend the unauthenticated API budget again. */
async function githubStars(repo: string | null): Promise<number> {
  const slug = repo?.match(/^https:\/\/github\.com\/([^/]+\/[^/#]+)/i)?.[1]
  if (!slug) return 0
  const hit = starsCache.get(slug)
  if (hit && Date.now() - hit.at < (hit.ok ? STARS_MS : STARS_FAIL_MS)) return hit.stars
  if (Date.now() < starsPausedUntil) return 0
  let stars = 0
  let ok = false
  try {
    const res = await fetch(`https://api.github.com/repos/${slug}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "opencode-plugin-market" },
      signal: AbortSignal.timeout(5000),
    })
    if (res.status === 403 || res.status === 429) starsPausedUntil = Date.now() + STARS_FAIL_MS
    if (res.ok) {
      const body = (await res.json()) as { stargazers_count?: unknown }
      if (typeof body.stargazers_count === "number") stars = body.stargazers_count
      ok = true
    }
  } catch {}
  starsCache.set(slug, { at: Date.now(), stars, ok })
  return stars
}

/** A combined popularity rank: monthly npm downloads and GitHub stars, each on a log scale. */
const npmRank = (item: { downloads: number; stars: number }) =>
  Math.log10(item.downloads + 10) + Math.log10(item.stars + 10)

/* ---------- plugin preview images ---------- */

// A README content image becomes a preview (up to six ranked candidates; no auto-generated social card or placeholder
// when none exist). Only URLs are cached; no image bytes are held server-side, and the cache is bounded.
const PREVIEW_OK_MS = 12 * 60 * 60 * 1000
const PREVIEW_MISS_MS = 30 * 60 * 1000
const PREVIEW_RETRY_MS = 2 * 60 * 1000
const PREVIEW_MAX = 1200
const previewCache = new Map<string, { at: number; images: string[]; ok: boolean }>()

const repoParts = (repo: string | null) => repo?.match(/^https:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+)\/?$/i)?.slice(1, 3) ?? null

// Node/Bun fetch ignores the macOS system proxy, so raw.githubusercontent.com timeouts even when the browser can load it.
let proxyReady: Promise<string | null> | undefined
function systemProxy(): Promise<string | null> {
  const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
  if (env) return Promise.resolve(env)
  if (proxyReady) return proxyReady
  proxyReady = new Promise((resolve) => {
    if (process.platform !== "darwin") return resolve(null)
    execFile("scutil", ["--proxy"], { timeout: 2000 }, (error, stdout) => {
      if (error) return resolve(null)
      const value = (key: string) => stdout.match(new RegExp(`\\b${key}\\s*:\\s*(\\S+)`))?.[1] ?? ""
      const enabled = value("HTTPSEnable") === "1" ? "HTTPS" : value("HTTPEnable") === "1" ? "HTTP" : ""
      const host = enabled ? value(`${enabled}Proxy`) : ""
      const port = enabled ? value(`${enabled}Port`) : ""
      resolve(host && port ? `http://${host}:${port}` : null)
    })
  })
  return proxyReady
}

async function githubFetch(url: string, init: RequestInit & { proxy?: string } = {}) {
  const proxy = await systemProxy()
  if (proxy && (process.versions as { bun?: string }).bun) {
    try {
      return await fetch(url, { ...init, proxy } as RequestInit)
    } catch {}
  }
  return fetch(url, init)
}

type TextResult = { text: string | null; ok: boolean; missing: boolean }

async function fetchLimitedText(url: string, maxBytes = 256 * 1024): Promise<TextResult> {
  try {
    const res = await githubFetch(url, {
      headers: { accept: "text/plain", "user-agent": "opencode-plugin-market" },
      signal: AbortSignal.timeout(8000),
    })
    if (res.status === 404) return { text: null, ok: false, missing: true }
    if (!res.ok) return { text: null, ok: false, missing: false }
    if (!res.body || typeof res.body.getReader !== "function") {
      const full = await res.text()
      return { text: full.length > maxBytes ? full.slice(0, maxBytes) : full, ok: true, missing: false }
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let total = 0
    let text = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value as Uint8Array
      if (total + chunk.byteLength > maxBytes) {
        await reader.cancel().catch(() => {})
        break
      }
      total += chunk.byteLength
      text += decoder.decode(chunk, { stream: true })
    }
    text += decoder.decode()
    return { text, ok: true, missing: false }
  } catch {
    return { text: null, ok: false, missing: false }
  }
}

async function readmePreviews(repo: string): Promise<{ images: string[]; ok: boolean }> {
  const parts = repoParts(repo)
  if (!parts) return { images: [], ok: true }
  const [owner, name] = parts
  for (const file of ["README.md", "readme.md"]) {
    const got = await fetchLimitedText(`https://raw.githubusercontent.com/${owner}/${name}/HEAD/${file}`)
    // A network failure is not proof that there are no images: retry soon instead of caching a miss for 30 minutes.
    if (!got.ok && !got.missing) return { images: [], ok: false }
    if (!got.ok || !got.text) continue
    return { images: rankReadmeImages(got.text, owner, name).slice(0, 6), ok: true }
  }
  return { images: [], ok: true }
}

async function previewImages(name: string): Promise<string[]> {
  const hit = previewCache.get(name)
  const ttl = hit && Date.now() - hit.at < (hit.images.length ? PREVIEW_OK_MS : hit.ok ? PREVIEW_MISS_MS : PREVIEW_RETRY_MS)
  if (hit && ttl) {
    previewCache.delete(name)
    previewCache.set(name, hit)
    return hit.images
  }
  let images: string[] = []
  let ok = true
  try {
    const meta = await npmInfo(name)
    const parts = repoParts(meta.repo)
    if (parts) {
      const repo = `https://github.com/${parts[0]}/${parts[1]}`
      const result = await readmePreviews(repo)
      images = result.images
      ok = result.ok
    }
  } catch {
    ok = false
  }
  previewCache.delete(name)
  previewCache.set(name, { at: Date.now(), images, ok })
  while (previewCache.size > PREVIEW_MAX) {
    const oldest = previewCache.keys().next().value
    if (oldest === undefined) break
    previewCache.delete(oldest)
  }
  return images
}

/* ---------- catalog ---------- */

// 2.6MB of JSON, parsed again by every dialog open; the plugin only needs the file read when the day turns.
let memo: Catalog | undefined

async function cachedCatalog(): Promise<Catalog | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(cachePath, "utf8"))
    // v6 differs only by the derived tuiOnly field; keeping it readable avoids an empty page when the API is down.
    if ((value.v !== CACHE_V && value.v !== 6) || !Array.isArray(value.items)) return undefined
    const items = (value.items as Array<Partial<Entry>>).map((entry) => {
      const surfaces = Array.isArray(entry.surfaces) ? entry.surfaces.map(String) : []
      return {
        ...entry,
        surfaces,
        tuiOnly: typeof entry.tuiOnly === "boolean" ? entry.tuiOnly : !desktop(surfaces),
      } as Entry
    })
    // Older caches did not record zhReady. If none of their descriptions differ, the Chinese request had failed.
    const legacyZhReady = items.some((entry) => entry.descriptionZh && entry.descriptionZh !== entry.description)
    const zhReady = typeof (value as Catalog).zhReady === "boolean" ? (value as Catalog).zhReady : legacyZhReady
    return { ...(value as Catalog), items, zhReady }
  } catch {}
  return undefined
}

const catalogFresh = (catalog: Catalog) =>
  Date.now() - catalog.at < (catalog.zhReady === false ? CATALOG_RETRY_MS : CACHE_MS)

async function readCatalog(refresh = false): Promise<Catalog> {
  if (!refresh && memo && catalogFresh(memo)) return memo
  const cached = await cachedCatalog()
  if (!refresh && cached && catalogFresh(cached)) return (memo = cached)
  try {
    return (memo = await downloadCatalog())
  } catch (error) {
    // The index has moved hosts once already. A stale catalog beats an empty page.
    if (cached) return (memo = cached)
    throw error
  }
}

const time = (value: unknown) => Date.parse(String(value ?? "")) || 0
const today = () => Math.floor(Date.now() / 86_400_000) * 86_400_000

type Payload = {
  categories?: Array<Record<string, unknown>>
  plugins?: Array<Record<string, unknown>>
}

/** One language per request. A non-English locale still names every package, so the two can be paired by name. */
async function readLocale(locale: string): Promise<Payload> {
  const res = await fetch(`${CATALOG}?locale=${locale}`, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = (await res.json()) as Payload
  if (!Array.isArray(body.plugins) || !body.plugins.length) throw new Error("catalog is empty")
  return body
}

async function downloadCatalog(): Promise<Catalog> {
  let failure = ""
  try {
    // Fetch both languages together: a slow Chinese catalog must not serialize behind the English one.
    const [en, zh] = await Promise.all([
      readLocale("en"),
      readLocale("zh").catch(() => undefined as Payload | undefined),
    ])
    const zhReady = Boolean(zh && Array.isArray(zh.plugins) && zh.plugins.length)
    const named = new Map((zh?.plugins ?? []).map((entry): [string, Record<string, unknown>] => [String(entry.name ?? ""), entry]))
    const labelEn = new Map((en.categories ?? []).map((item): [string, string] => [String(item.id ?? ""), String(item.name ?? "")]))
    const labelZh = new Map((zh?.categories ?? []).map((item): [string, string] => [String(item.id ?? ""), String(item.name ?? "")]))
    const items: Entry[] = (en.plugins ?? []).map((entry) => {
      const name = String(entry.name ?? "")
      const category = String(entry.category ?? "")
      const description = String(entry.description ?? "")
      const surfaces = Array.isArray(entry.surfaces) ? entry.surfaces.map(String) : []
      return {
        name,
        title: String(entry.title ?? name),
        version: String(entry.version ?? ""),
        owner: String(entry.owner ?? ""),
        avatar: entry.avatar ? String(entry.avatar) : null,
        description,
        descriptionZh: String(named.get(name)?.description ?? description) || description,
        stars: Number(entry.stars ?? 0),
        downloads: Number(entry.downloadsMonth ?? 0),
        score: Number(entry.score ?? 0),
        category,
        // The API names a category in the language it was asked in; the table only covers an id it has not named yet.
        label: labelEn.get(category) || CATEGORY_LABELS[category] || category,
        labelZh: labelZh.get(category) || CATEGORY_LABELS[category] || category,
        opencode: (entry.opencode as string | null) ?? null,
        surfaces,
        tuiOnly: !desktop(surfaces),
        health: String(entry.health ?? ""),
        pushedAt: time(entry.updatedAt),
        keywords: Array.isArray(entry.keywords) ? entry.keywords.join(" ").toLowerCase() : "",
      }
    })
    const categories: Category[] = [...new Set(items.map((item) => item.category))]
      .map((id) => {
        const first = items.find((item) => item.category === id)!
        return { id, label: first.label, labelZh: first.labelZh, count: items.filter((item) => item.category === id).length }
      })
      .sort((a, b) => b.count - a.count)
    const next = { v: CACHE_V, at: Date.now(), items, categories, zhReady }
    // A failed write costs the next start a download, nothing more.
    await fs.mkdir(join(configDir, SELF), { recursive: true }).catch(() => {})
    await fs.writeFile(cachePath, JSON.stringify(next)).catch(() => {})
    return next
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  throw new Error(`err.catalogFailed ${failure}`)
}

/** Removes every downloaded copy of a package, so uninstalling leaves nothing behind on disk. */
async function dropPackageCache(name: string): Promise<void> {
  if (!name || localSpec(name)) return
  const { dir, prefix } = cacheSlot(name)
  const root = dir ? join(homedir(), ".cache/opencode/npm", dir) : join(homedir(), ".cache/opencode/npm")
  try {
    for (const entry of await fs.readdir(root)) {
      if (!entry.startsWith(prefix)) continue
      await fs.rm(join(root, entry), { recursive: true, force: true }).catch(() => {})
    }
  } catch {}
}

/* ---------- install ---------- */

/** The CLI that owns this server, falling back to the desktop app's bundled copy. */
async function cliCandidates(): Promise<string[]> {
  const found: string[] = []
  if (/opencode/i.test(process.execPath ?? "")) found.push(process.execPath)
  const root = join(homedir(), "Library/Application Support/ai.opencode.desktop/cli")
  try {
    const versions = (await fs.readdir(root)).sort().reverse()
    for (const version of versions) found.push(join(root, version, "opencode-cli"))
  } catch {}
  found.push(join(homedir(), ".local/bin/opencode"))
  return found
}

async function runCli(args: string[], extraEnv: Record<string, string> = {}): Promise<void> {
  let failure = ""
  for (const bin of await cliCandidates()) {
    try {
      await fs.access(bin)
    } catch {
      continue
    }
    const result = await new Promise<{ code: number; output: string }>((resolve) => {
      // The market compares versions on npmjs, so the CLI must install from the same registry. The user's own
      // registry may be a mirror that lags or, as seen here, answers 500 for a scoped package. Both spellings, because
      // which one the bundled runtime reads is not documented.
      const child = spawn(bin, args, {
        env: {
          ...process.env,
          npm_config_registry: "https://registry.npmjs.org",
          NPM_CONFIG_REGISTRY: "https://registry.npmjs.org",
          ...extraEnv,
        },
      })
      let output = ""
      // Installing a package that is not in the npm cache yet can take minutes; the page polls `job` instead.
      const timer = setTimeout(() => {
        child.kill()
        resolve({ code: 1, output: `${output}\nerr.cliTimeout` })
      }, 600_000)
      child.stdout.on("data", (chunk) => (output += chunk))
      child.stderr.on("data", (chunk) => (output += chunk))
      child.on("error", (error) => {
        clearTimeout(timer)
        resolve({ code: 1, output: String(error) })
      })
      child.on("close", (code) => {
        clearTimeout(timer)
        resolve({ code: code ?? 0, output })
      })
    })
    if (result.code === 0) return
    failure = result.output.trim() || `err.cliExit ${result.code}`
    // A missing binary reads differently from a failed install; only the former is worth retrying.
    if (!/ENOENT/.test(result.output)) throw new Error(failure)
  }
  throw new Error(failure || "err.cliMissing")
}

export default Plugin.define({
  id: SELF,
  async setup(ctx) {
    type Runtime = { id: string; source: Record<string, unknown>; state: { status: string; error?: string } }

    const list = async (): Promise<Runtime[]> => {
      const listed = await ctx.plugin.list()
      return (Array.isArray(listed) ? listed : ((listed as { data?: unknown[] })?.data ?? [])) as Runtime[]
    }

    const specsFrom = async (paths: string[]): Promise<string[]> => {
      const out: string[] = []
      for (const path of paths) {
        let src = ""
        try {
          src = await fs.readFile(path, "utf8")
        } catch {
          continue
        }
        for (const spec of entrySpecs(src)) if (!out.includes(spec)) out.push(spec)
      }
      return out
    }

    /** Every configured spec: the two server files plus the CLI list, whose packages are just as installed. */
    const specs = async (): Promise<string[]> => specsFrom([...(await configPaths()), cliPath])
    const serverSpecs = async (): Promise<string[]> => specsFrom(await configPaths())

    const find = (runtime: Runtime[], spec: string) =>
      runtime.find((plugin) => {
        const target = String(plugin.source.target ?? plugin.source.path ?? plugin.id)
        return bareSpec(target) === bareSpec(spec)
      })

    /** Waits until the runtime agrees that a spec is loaded (or gone), so the list never shows a stale answer. */
    const settle = async (spec: string, present: boolean, timeout: number): Promise<boolean> => {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        if (Boolean(find(await list(), spec)) === present) return true
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      return false
    }

    /** Waits for the runtime to report a loaded version other than `before`, so a reload in flight is not read as a failure. */
    const waitVersion = async (spec: string, before: string | null, timeout: number) => {
      const deadline = Date.now() + timeout
      let current = before
      while (Date.now() < deadline) {
        const found = find(await list(), spec)?.source.version as string | undefined
        if (found !== undefined) {
          current = found
          if (!before || found !== before) break
        }
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      return current
    }

    const market = async (filter: Filter) => {
      const { at, items, categories } = await readCatalog(filter.refresh)
      const activeSpecs = (await specs()).filter((spec) => !spec.startsWith("-"))
      const installed = new Set(activeSpecs.map(bareSpec))
      const isInstalled = (entry: Entry) => [...installed].some((spec) => samePackage(spec, entry.name))
      const query = filter.query.trim()
      // With a query, the fuzzy order is the ranking. Without one, the user's sort decides.
      let rows: Array<Entry & { installed: boolean; offCatalog?: boolean }>
      if (filter.installed) {
        // The Installed view is the configured inventory, not a catalog filter: list every installed package even
        // when OpenDock does not list it (or its surface/API metadata would hide it under "runs here").
        rows = (query ? search(items, query) : sortRows(items, filter.sort, filter.dir))
          .filter((entry) => isInstalled(entry))
          .filter((entry) => !filter.hidden.includes(entry.name))
          .filter((entry) => !filter.only || filter.only.includes(entry.name))
          .map((entry) => ({ ...entry, installed: true }))
        const catalogNames = [...new Set(items.map((entry) => entry.name))]
        const runtime = await list()
        for (const spec of activeSpecs) {
          if (localSpec(spec)) continue
          const name = bareSpec(spec)
          if (!name || name === SELF || name === "opencode-plugin-market") continue
          if (catalogNames.some((known) => samePackage(known, name))) continue
          if (filter.hidden.includes(name)) continue
          if (filter.only && !filter.only.includes(name)) continue
          if (query && !name.toLowerCase().includes(query.toLowerCase())) continue
          if (rows.some((row) => samePackage(row.name, name))) continue
          const version = (find(runtime, spec)?.source.version as string | undefined) ?? specVersion(spec) ?? ""
          rows.push({
            name,
            title: name,
            version,
            owner: "",
            avatar: null,
            description: "",
            descriptionZh: "",
            stars: 0,
            downloads: 0,
            score: 0,
            category: "",
            label: "",
            labelZh: "",
            opencode: null,
            surfaces: [],
            tuiOnly: false,
            health: "",
            pushedAt: 0,
            keywords: "",
            installed: true,
            offCatalog: true,
          })
        }
      } else {
        rows = (query ? search(items, query) : sortRows(items, filter.sort, filter.dir))
          .filter((entry) => matches(entry, filter as Filters))
          .map((entry) => ({ ...entry, installed: isInstalled(entry) }))
      }

      // Counts come from the whole catalog, as the site shows them, not from the current search.
      const count = (test: (entry: Entry) => boolean) => items.filter(test).length

      return {
        at,
        total: rows.length,
        items: rows.slice(filter.offset, filter.offset + filter.limit),
        categories,
        counts: {
          health: {
            ok: count((entry) => entry.health === "ok"),
            warn: count((entry) => entry.health === "warn"),
            danger: count((entry) => entry.health === "danger"),
          },
          opencode: {
            // What the page's "runs here" option means: this API version, and a surface the desktop app can load.
            v2: count((entry) => (entry.opencode === "v2" || entry.opencode === "both") && desktop(entry.surfaces)),
            v1: count((entry) => entry.opencode === "v1" || entry.opencode === "both"),
            none: count((entry) => entry.opencode === null),
          },
          host: {
            tui: count((entry) => (entry.opencode === "v2" || entry.opencode === "both") && entry.surfaces.includes("tui")),
          },
          days: {
            d1: count((entry) => entry.pushedAt >= today() - 1 * 86_400_000),
            d7: count((entry) => entry.pushedAt >= today() - 7 * 86_400_000),
            d30: count((entry) => entry.pushedAt >= today() - 30 * 86_400_000),
            d90: count((entry) => entry.pushedAt >= today() - 90 * 86_400_000),
            d365: count((entry) => entry.pushedAt >= today() - 365 * 86_400_000),
          },
          stars: {
            s10: count((entry) => entry.stars >= 10),
            s100: count((entry) => entry.stars >= 100),
            s1000: count((entry) => entry.stars >= 1000),
          },
        },
      }
    }

    /**
     * The CLI writes its own idea of the configuration, into a file this app may not even read, so it is used only as a
     * downloader: the files are put back exactly as they were and every edit goes through `patchConfig` instead.
     */
    const download = async (args: string[]): Promise<void> => {
      // Run the CLI against a throwaway config copy: it still downloads into the shared package cache, but any
      // file it writes (or creates) cannot touch the live configuration or race with edits made meanwhile.
      const root = await fs.mkdtemp(join(tmpdir(), "opencode-market-"))
      try {
        const xdg = join(root, "config")
        const dir = join(xdg, "opencode")
        await fs.mkdir(dir, { recursive: true })
        for (const path of await configPaths()) await fs.copyFile(path, join(dir, path.split("/").at(-1)!))
        await runCli(args, { XDG_CONFIG_HOME: xdg })
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    }

    const install = async (input: { name: string }) => {
      const written = new Map<string, string>()
      let saved: SavedConfig[] = []
      try {
        if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(input.name)) throw new Error("err.badName")
        // Pin the version npm publishes. A bare spec is resolved through this machine's npm mirror at load time, and
        // that mirror's `latest` lags behind npmjs, which is how an update could look done and change nothing.
        const { version, tuiOnly } = await npmInfo(input.name)
        if (!version) throw new Error("err.noLatest")
        const spec = `${input.name}@${version}`
        await download(["plugin", "add", spec])
        // A package that exports only `./tui` is a CLI plugin: OpenCode loads it from cli.json, never from the server.
        const target = tuiOnly ? await cliTarget() : await writeTarget()
        saved = await readConfigs(true)
        const activeNamed = (entry: unknown) => {
          const value = entrySpec(entry)
          return Boolean(value) && !value.startsWith("-") && samePackage(bareSpec(value), input.name)
        }
        const oldString = (entry: unknown) => typeof entry === "string" && activeNamed(entry) && entry !== spec
        const oldObject = (entry: unknown) =>
          typeof entry === "object" && entry !== null && activeNamed(entry) && entrySpec(entry) !== spec
        // If another config file holds this plugin in object form, carry its options over to the new entry.
        const carriedObject = saved
          .flatMap((item) => pluginsOf(item.src) as unknown[])
          .find((entry) => typeof entry === "object" && entry !== null && activeNamed(entry))
        const added = carriedObject ? { ...(carriedObject as Record<string, unknown>), package: spec } : spec
        // Installing a newer version replaces the earlier pin instead of listing the package twice.
        for (const item of saved) {
          const before = pluginsOf(item.src) as unknown[]
          if (item.path === target) {
            const already = before.some((entry) => activeNamed(entry) && entrySpec(entry) === spec)
            if (already && !before.some(oldString) && !before.some(oldObject)) continue
            await editConfig(
              written,
              item.path,
              (src) => {
                let out = removePluginEntries(src, oldString)
                out = retargetPluginEntries(out, oldObject, spec)
                const has = (pluginsOf(out) as unknown[]).some((entry) => activeNamed(entry) && entrySpec(entry) === spec)
                return has ? out : addEntry(out, added)
              },
              (entries) => {
                const out: unknown[] = []
                let has = false
                for (const entry of entries) {
                  if (!activeNamed(entry)) {
                    out.push(entry)
                    continue
                  }
                  const value = entrySpec(entry)
                  if (value === spec) {
                    out.push(entry)
                    has = true
                  } else if (typeof entry === "object" && entry !== null) {
                    out.push({ ...(entry as Record<string, unknown>), package: spec })
                    has = true
                  }
                }
                if (!has) out.push(added)
                return out
              },
            )
          } else {
            if (!before.some(activeNamed)) continue
            await editConfig(
              written,
              item.path,
              (src) => removePluginEntries(src, activeNamed),
              (entries) => entries.filter((entry) => !activeNamed(entry)),
            )
          }
        }
        if (tuiOnly) return { ok: true, error: null, restart: true }
        if (!(await settle(input.name, true, 90_000))) {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.notLoaded" }
        }
        // An installed plugin can still be broken; say so now and restore the config instead of leaving a dead pin.
        const loaded = find(await list(), input.name)
        if (!loaded) {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.notLoaded" }
        }
        if (loaded.state.status !== "active") {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.loadFailed" }
        }
        return { ok: true, error: null }
      } catch (error) {
        await rollbackConfigs(saved, written)
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    const uninstall = async (input: { name: string }) => {
      const written = new Map<string, string>()
      let saved: SavedConfig[] = []
      try {
        saved = await readConfigs(true)
        const match = (entry: unknown) => {
          const value = entrySpec(entry)
          return Boolean(value) && !value.startsWith("-") && samePackage(bareSpec(value), input.name)
        }
        let lastSpec = ""
        let removed = false
        for (const item of saved) {
          for (;;) {
            const current = await fs.readFile(item.path, "utf8")
            const hit = (pluginsOf(current) as unknown[]).find(match)
            if (hit === undefined) break
            await editConfig(
              written,
              item.path,
              (src) => removePluginEntries(src, match),
              (before) => before.filter((entry) => !match(entry)),
            )
            if ((await fs.readFile(item.path, "utf8")) === current) break
            lastSpec = entrySpec(hit)
            removed = true
          }
        }
        if (!removed) throw new Error("err.notConfigured")
        if (!(await settle(lastSpec, false, 20_000))) {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.notConverged" }
        }
        await dropPackageCache(bareSpec(lastSpec))
        return { ok: true, error: null }
      } catch (error) {
        await rollbackConfigs(saved, written)
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    /** Installed npm plugins with the version this server runs, the version npm publishes, and where its releases are. */
    const updates = async () => {
      const specsInstalled = (await specs()).filter((spec) => !spec.startsWith("-"))
      const runtime = await list()
      const items = await Promise.all(
        specsInstalled
          .map((spec) => ({ spec, name: bareSpec(spec) }))
          .filter(({ name }) => name && !localSpec(name))
          .map(async ({ spec, name }) => {
            // CLI-only plugins never appear in the server runtime; their pinned spec says which version is installed.
            const current = (find(runtime, spec)?.source.version as string | undefined) ?? specVersion(spec)
            const { version, repo } = await npmInfo(name)
            return { name, current, latest: version, repo, pending: Boolean(current && version && newer(version, current)) }
          }),
      )
      return { items }
    }

    /** npm plugins the OpenDock catalog does not list; only packages that declare an OpenCode surface pass. */
    const npmSearch = async (input: { query: string; limit: number; offset: number }) => {
      const query = input.query.trim()
      const limit = Math.min(Math.max(Math.floor(input.limit) || 20, 1), 60)
      const offset = Math.max(Math.floor(input.offset) || 0, 0)
      const maxHits = 60
      const known = new Set<string>()
      try {
        for (const entry of (await readCatalog()).items) known.add(entry.name)
      } catch {}
      // Full-text search, not only the `opencode-plugin` keyword: keyword-only results are almost all catalogued already.
      const text = query ? `${query} opencode plugin` : "opencode plugin"
      const res = await fetch(`${NPM_SEARCH}?text=${encodeURIComponent(text)}&size=250`, { signal: AbortSignal.timeout(15_000) })
      if (!res.ok) throw new Error(`err.npmSearchFailed HTTP ${res.status}`)
      const body = (await res.json()) as {
        objects?: Array<{ package?: Record<string, unknown>; downloads?: { monthly?: unknown } }>
      }
      const sdk = (name: string) =>
        name === "opencode" || name === "opencode-plugin-market" || name.startsWith("@opencode/") || name.startsWith("@opencode-ai/")
      const seen = new Set<string>()
      const candidates: Array<{ name: string; description: string; downloads: number }> = []
      for (const item of body.objects ?? []) {
        const pkg = item.package ?? {}
        const name = typeof pkg.name === "string" ? pkg.name : ""
        if (!name || known.has(name) || sdk(name) || seen.has(name)) continue
        seen.add(name)
        candidates.push({
          name,
          description: String(pkg.description ?? ""),
          downloads: Number(item.downloads?.monthly ?? 0) || 0,
        })
      }
      const installed = new Set((await specs()).filter((spec) => !spec.startsWith("-")).map(bareSpec))
      const items: Array<{
        name: string
        version: string | null
        description: string
        repo: string | null
        tuiOnly: boolean
        installed: boolean
        downloads: number
        stars: number
      }> = []
      // Validate in batches: a keyword alone does not prove the package is an OpenCode plugin. The 60-hit pool is
      // fixed before paging, so every page is sorted from the same ranked set.
      for (let i = 0; i < candidates.length && items.length < maxHits; i += 10) {
        const batch = candidates.slice(i, i + 10)
        const checked = await Promise.all(
          batch.map(async (item) => {
            const meta = await npmInfo(item.name)
            if (!meta.version || !meta.plugin) return null
            return {
              name: item.name,
              version: meta.version,
              description: meta.description || item.description,
              repo: meta.repo,
              tuiOnly: meta.tuiOnly,
              installed: [...installed].some((spec) => samePackage(spec, item.name)),
              downloads: item.downloads,
              stars: 0,
            }
          }),
        )
        for (const hit of checked) {
          if (!hit || items.length >= maxHits || items.some((existing) => existing.name === hit.name)) continue
          items.push(hit)
        }
      }
      // One combined rank from monthly npm downloads and GitHub stars.
      await Promise.all(items.map(async (hit) => (hit.stars = await githubStars(hit.repo))))
      items.sort((a, b) => npmRank(b) - npmRank(a) || b.downloads - a.downloads || a.name.localeCompare(b.name))
      return { items: items.slice(offset, offset + limit), total: items.length }
    }

    /** Display previews for the packages on the current page: first README content image, or none. */
    const previews = async (input: { names: string[] }) => {
      const valid = /^(@[\w.-]+\/)?[\w.-]+$/
      const names = [...new Set(input.names.filter((name) => typeof name === "string" && valid.test(name)))].slice(0, 20)
      const items: Array<{ name: string; images: string[] }> = new Array(names.length)
      let next = 0
      const worker = async () => {
        for (;;) {
          const index = next++
          if (index >= names.length) return
          items[index] = { name: names[index], images: await previewImages(names[index]) }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, names.length) }, worker))
      return { items }
    }

    const update = async (input: { name: string }) => {
      const written = new Map<string, string>()
      let saved: SavedConfig[] = []
      try {
        if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(input.name)) throw new Error("err.badName")
        saved = await readConfigs(true)
        const matchesName = (entry: unknown) => {
          const value = entrySpec(entry)
          return Boolean(value) && !value.startsWith("-") && samePackage(bareSpec(value), input.name)
        }
        const sources = saved.filter((item) => (pluginsOf(item.src) as unknown[]).some(matchesName))
        if (!sources.length) throw new Error("err.notConfigured")
        const before = (find(await list(), input.name)?.source.version as string | undefined) ?? null
        // The CLI's own `update` trusts the mirror's `latest` and so finds nothing; the version to move to is the one
        // npmjs publishes, and asking for it by number is what makes the download happen.
        const { version, tuiOnly } = await npmInfo(input.name)
        if (!version) throw new Error("err.noLatest")
        const next = `${input.name}@${version}`
        const currentSpecs = sources.flatMap((item) => (pluginsOf(item.src) as unknown[]).filter(matchesName).map(entrySpec))
        if (currentSpecs.every((spec) => spec === next)) throw new Error("err.alreadyCurrent")
        await download(["plugin", "add", next])
        // Strings move to the new pin; object entries keep their options with only the package spec bumped.
        const rewrite = (src: string, added: string | Record<string, unknown>) => {
          let out = retargetPluginEntries(
            src,
            (entry) => typeof entry === "object" && entry !== null && matchesName(entry) && entrySpec(entry) !== next,
            next,
          )
          out = removePluginEntries(out, (entry) => typeof entry === "string" && matchesName(entry) && entry !== next)
          const has = (pluginsOf(out) as unknown[]).some((entry) => matchesName(entry) && entrySpec(entry) === next)
          return has ? out : addEntry(out, added)
        }
        const expectRewrite = (beforeEntries: unknown[], added: string | Record<string, unknown>) => {
          const out: unknown[] = []
          let has = false
          for (const entry of beforeEntries) {
            if (!matchesName(entry)) {
              out.push(entry)
              continue
            }
            if (entrySpec(entry) === next) {
              out.push(entry)
              has = true
            } else if (typeof entry === "object" && entry !== null) {
              out.push({ ...(entry as Record<string, unknown>), package: next })
              has = true
            }
          }
          if (!has) out.push(added)
          return out
        }
        // Where a plugin is listed decides how it is verified; the new version's exports decide if it must move.
        const cliOnly = sources.every((item) => item.path === cliPath)
        if (tuiOnly && !cliOnly) {
          // The new version is CLI-only: move it out of the server config, which can never load it; keep its options.
          const movedObject = sources
            .flatMap((item) => (pluginsOf(item.src) as unknown[]).filter(matchesName))
            .find((entry) => typeof entry === "object" && entry !== null)
          const moved = movedObject ? { ...(movedObject as Record<string, unknown>), package: next } : next
          for (const item of sources) {
            await editConfig(
              written,
              item.path,
              (src) => removePluginEntries(src, matchesName),
              (beforeEntries) => beforeEntries.filter((entry) => !matchesName(entry)),
            )
          }
          await editConfig(
            written,
            await cliTarget(),
            (src) => rewrite(src, moved),
            (beforeEntries) => expectRewrite(beforeEntries, moved),
          )
          return { ok: true, error: null, restart: true }
        }
        // Every copy changes to the pinned spec; a file already holding only it is left alone.
        for (const item of sources) {
          const entries = pluginsOf(item.src) as unknown[]
          if (entries.filter(matchesName).every((entry) => entrySpec(entry) === next)) continue
          const ownObject = entries.filter(matchesName).find((entry) => typeof entry === "object" && entry !== null)
          const added = ownObject ? { ...(ownObject as Record<string, unknown>), package: next } : next
          await editConfig(
            written,
            item.path,
            (src) => rewrite(src, added),
            (beforeEntries) => expectRewrite(beforeEntries, added),
          )
        }
        // A plugin listed in cli.json is loaded by the terminal client; the server runtime never sees it.
        if (cliOnly) return { ok: true, error: null, restart: true }
        const after = await waitVersion(next, before, 20_000)
        const loaded = find(await list(), input.name)
        if (loaded && loaded.state.status !== "active") {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.loadFailed" }
        }
        // The running plugin must report the target version; an old or missing version means the reload did not happen.
        if (after !== version) {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.updateFailed" }
        }
        return { ok: true, error: null }
      } catch (error) {
        await rollbackConfigs(saved, written)
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    /** Package name -> one-line description, from the catalog already in memory or on disk. Never waits on the network. */
    const describeFrom = async () => {
      const about = new Map<string, string>()
      const catalog = memo ?? (await cachedCatalog())
      if (catalog) {
        memo = catalog
        for (const entry of catalog.items) about.set(entry.name, entry.description)
      }
      const byLeaf = new Map<string, string>()
      const ambiguous = new Set<string>()
      for (const [name, text] of about) {
        const leaf = core(bareSpec(name))
        if (byLeaf.has(leaf)) ambiguous.add(leaf)
        else byLeaf.set(leaf, text)
      }
      return (spec: string) => {
        const leaf = core(bareSpec(spec))
        return about.get(bareSpec(spec)) ?? (ambiguous.has(leaf) ? "" : (byLeaf.get(leaf) ?? ""))
      }
    }

    /**
     * Every entry in `plugins[]`, including the `-id` lines that disable one and specs that are only a local path.
     * This is the list the market's Discover/Installed tabs cannot show, because those only know catalog packages.
     */
    const toggles = async () => {
      const raw = (await serverSpecs()).slice()

      const runtime = await list()
      // A disabled plugin has no runtime entry, so its "-id" line is the only link to it.
      const offBySpec = new Map([...pairDisabled(raw)].map(([line, spec]) => [spec, line]))
      const describe = await describeFrom()
      const used = new Set<string>()

      const plugins: ToggleRow[] = []
      for (const spec of raw) {
        if (spec.startsWith("-")) continue
        const match = find(runtime, spec)
        const offSpec = offBySpec.get(spec)
        if (offSpec) used.add(offSpec)
        const id = match?.id ?? (offSpec ? bareSpec(offSpec.slice(1)) : bareSpec(spec))
        if (id === SELF || id === "opencode-plugin-market") continue
        plugins.push({
          id,
          spec,
          label: match?.id ?? id,
          version: (match?.source.version as string | undefined) ?? null,
          description: describe(spec),
          enabled: !offSpec,
          status: offSpec ? "off" : match?.state.status === "active" ? "active" : "failed",
          error: match?.state.error ?? null,
          toggleable: Boolean(match) || Boolean(offSpec),
        })
      }
      // A "-id" line whose package is no longer listed still belongs to someone: it is the only trace left of it.
      for (const spec of raw) {
        if (!spec.startsWith("-") || used.has(spec)) continue
        const id = bareSpec(spec.slice(1))
        if (id === SELF || id === "opencode-plugin-market") continue
        plugins.push({
          id,
          spec,
          label: id,
          version: null,
          description: describe(spec.slice(1)),
          enabled: false,
          status: "off",
          error: null,
          toggleable: true,
        })
      }

      const res = await ctx.skill.list()
      const skills = ((Array.isArray(res) ? res : ((res as { data?: unknown[] })?.data ?? [])) as Array<{
        id: string
        name: string
        description?: string
        path: string
      }>)
        .filter((skill) => skill.description)
        .map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.description ?? "",
          source: (skill.path.startsWith("/builtin") ? "builtin" : skill.path.includes("/node_modules/") ? "plugin" : "file") as SkillRow["source"],
        }))

      return { plugins, skills }
    }

    // The config write returns before the server reloads plugins, so read the list again until it agrees.
    const settleById = async (id: string, enabled: boolean): Promise<boolean> => {
      const deadline = Date.now() + 6000
      while (Date.now() < deadline) {
        if ((await list()).some((plugin) => plugin.id === id) === enabled) return true
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      return false
    }

    /**
     * Removes one exact entry, as the switch list sees it. `uninstall` matches by package name, which is right for the
     * catalog; here the entry may be a local directory, and a `-id` line has no package name at all.
     */
    const removeSpec = async (input: { spec: string; id: string }) => {
      const written = new Map<string, string>()
      let saved: SavedConfig[] = []
      try {
        // The market's own row is hidden from the list; the call itself has to refuse too.
        if (input.id === SELF || input.id === "opencode-plugin-market") throw new Error("err.self")
        if (core(bareSpec(input.spec.replace(/^-/, ""))) === SELF) throw new Error("err.self")
        saved = await readConfigs()
        // Both files may list the same package; the app merges them, so one file is not enough to remove it.
        const targets = new Set([input.spec, `-${input.spec}`, `-${input.id}`, `-${bareSpec(input.spec)}`])
        const match = (entry: unknown) => targets.has(entrySpec(entry))
        let removed = false
        for (const item of saved) {
          for (;;) {
            const current = await fs.readFile(item.path, "utf8")
            if (!(pluginsOf(current) as unknown[]).some(match)) break
            await editConfig(
              written,
              item.path,
              (src) => removePluginEntries(src, match),
              (before) => before.filter((entry) => !match(entry)),
            )
            if ((await fs.readFile(item.path, "utf8")) === current) break
            removed = true
          }
        }
        if (!removed) throw new Error("err.notConfigured")
        if (!(await settle(input.spec, false, 5_000))) {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.notConverged" }
        }
        await dropPackageCache(bareSpec(input.spec.replace(/^-/, "")))
        return { ok: true, error: null }
      } catch (error) {
        await rollbackConfigs(saved, written)
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    const setEnabled = async (input: { id: string; enabled: boolean }) => {
      const written = new Map<string, string>()
      let saved: SavedConfig[] = []
      try {
        saved = await readConfigs()
        if (input.enabled) {
          // The line may carry a version or a scope (`-@scope/thing@1.2.3`), so match on the name, not on `-id`.
          for (const item of saved) {
            for (;;) {
              const current = await fs.readFile(item.path, "utf8")
              const line = (pluginsOf(current) as unknown[])
                .filter((entry): entry is string => typeof entry === "string")
                .find((candidate) => {
                  if (!candidate.startsWith("-")) return false
                  const inner = candidate.slice(1)
                  return inner === input.id || bareSpec(inner) === input.id
                })
              if (!line) break
              await editConfig(written, item.path, (src) => removeEntry(src, line), (before) => removeOne(before, line))
              if ((await fs.readFile(item.path, "utf8")) === current) break
            }
          }
        } else {
          // A "-id" must sit after its package to take effect, so it goes in the file that lists that package.
          const entry = `-${input.id}`
          const path = await fileListing(input.id)
          await editConfig(
            written,
            path,
            (src) => (pluginsOf(src).includes(entry) ? src : addEntry(src, entry)),
            (before) => [...before, entry],
          )
        }
        if (!(await settleById(input.id, input.enabled))) {
          await rollbackConfigs(saved, written)
          return { ok: false, error: "err.notConverged" }
        }
        return { ok: true, error: null }
      } catch (error) {
        await rollbackConfigs(saved, written)
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    // install, uninstall, update and a plugin switch all rewrite the same config. One at a time, or two writes interleave.
    let mutating = false
    const busy = { ok: false, error: "err.busy" }
    const once = <I, R>(run: (input: I) => Promise<R>, idle: R) => async (input: I) => {
      if (mutating) return idle
      mutating = true
      try {
        return await run(input)
      } finally {
        mutating = false
      }
    }

    // A cold npm install runs for minutes, longer than the page waits on one call. Those two operations start a job
    // and return at once; the page polls `job` until it settles.
    type Job = { state: "running" | "done" | "missing"; ok: boolean; error: string | null; restart?: boolean }
    const jobs = new Map<string, Job>()
    const startJob = (run: (input: { name: string }) => Promise<{ ok: boolean; error: string | null; restart?: boolean }>) =>
      async (input: { name: string }) => {
        if (mutating) return busy
        mutating = true
        jobs.set(input.name, { state: "running", ok: false, error: null })
        void run(input)
          .catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
          .then((result) => {
            const restart = "restart" in result && result.restart
            jobs.set(input.name, { state: "done", ok: result.ok, error: result.error, ...(restart ? { restart: true } : {}) })
          })
          .finally(() => {
            mutating = false
          })
        return { ok: true, error: null }
      }
    const job = async (input: { name: string }): Promise<Job> => jobs.get(input.name) ?? { state: "missing", ok: false, error: "err.noJob" }

    await ctx.rpc.register(Market, {
      market,
      updates,
      toggles,
      install: startJob(install),
      uninstall: once(uninstall, busy),
      update: startJob(update),
      setEnabled: once(setEnabled, busy),
      removeSpec: once(removeSpec, busy),
      npmSearch,
      previews,
      job,
    })
  },
})
