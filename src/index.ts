import { Plugin } from "@opencode/plugin"
import { Market } from "./rpc.ts"
import { addEntry, bareSpec, cacheSlot, core, desktop, localSpec, matches, newer, pairDisabled, pluginsOf, removeEntry, samePackage, search, sortRows } from "./logic.ts"
import type { Filters, SortDir, SortField } from "./logic.ts"
import fs from "node:fs/promises"
import { spawn } from "node:child_process"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

const SELF = "plugin-market"
// The site is database-backed now and serves its catalog from here. The repo's src/data/plugins.json that this used
// to read stopped being refreshed on 2026-11-29, so it still called every package by its old version and category.
const CATALOG = "https://www.opendock.net/api/v1/catalog"
const CACHE_MS = 12 * 60 * 60 * 1000
// Bump when the shape of a cached entry changes, so an old cache is refetched instead of read.
const CACHE_V = 7

const configDir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode")
const cachePath = join(configDir, SELF, ".catalog.json")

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
}

type Category = { id: string; label: string; labelZh: string; count: number }

type Catalog = { at: number; items: Entry[]; categories: Category[] }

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
  return paths[0]
}

type SavedConfig = { path: string; src: string }

async function readConfigs(): Promise<SavedConfig[]> {
  const saved: SavedConfig[] = []
  for (const path of await configPaths()) saved.push({ path, src: await fs.readFile(path, "utf8") })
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

const latestCache = new Map<string, { at: number; version: string | null; repo: string | null }>()
const LATEST_MS = 10 * 60 * 1000

/** `repository` from npm comes as a shorthand, a git URL or an object, depending on the package. */
const repoUrl = (value: unknown): string | null => {
  const url = typeof value === "string" ? value : (value as { url?: unknown } | undefined)?.url
  if (typeof url !== "string") return null
  const match = url.match(/(?:github\.com[/:]|^github:)([^/]+\/[^/#]+)/i) ?? url.match(/^([\w.-]+\/[\w.-]+?)(?:\.git)?$/)
  return match ? `https://github.com/${match[1].replace(/\.git$/, "")}` : null
}

async function npmInfo(name: string): Promise<{ version: string | null; repo: string | null }> {
  const hit = latestCache.get(name)
  if (hit && Date.now() - hit.at < LATEST_MS) return hit
  let version: string | null = null
  let repo: string | null = null
  try {
    const res = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2F")}/latest`, { signal: AbortSignal.timeout(5000) })
    if (res.ok) {
      const body = (await res.json()) as { version?: unknown; repository?: unknown }
      if (typeof body.version === "string") version = body.version
      repo = repoUrl(body.repository)
    }
  } catch {}
  const next = { at: Date.now(), version, repo }
  // Only a real answer is cached; a temporary lookup failure should be retried on the next check.
  if (version) latestCache.set(name, next)
  return next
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
    return { ...(value as Catalog), items }
  } catch {}
  return undefined
}

async function readCatalog(refresh = false): Promise<Catalog> {
  if (!refresh && memo && Date.now() - memo.at < CACHE_MS) return memo
  const cached = await cachedCatalog()
  if (!refresh && cached && Date.now() - cached.at < CACHE_MS) return (memo = cached)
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
  const res = await fetch(`${CATALOG}?locale=${locale}`, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = (await res.json()) as Payload
  if (!Array.isArray(body.plugins) || !body.plugins.length) throw new Error("catalog is empty")
  return body
}

async function downloadCatalog(): Promise<Catalog> {
  let failure = ""
  try {
    const en = await readLocale("en")
    // The second language is a nicety: an English page still reads, a missing one only loses the Chinese copy.
    const zh = await readLocale("zh").catch(() => undefined)
    const named = new Map((zh?.plugins ?? []).map((entry) => [String(entry.name ?? ""), entry]))
    const labelEn = new Map((en.categories ?? []).map((item) => [String(item.id ?? ""), String(item.name ?? "")]))
    const labelZh = new Map((zh?.categories ?? []).map((item) => [String(item.id ?? ""), String(item.name ?? "")]))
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
        descriptionZh: String(named.get(name)?.description ?? description),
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
    const next = { v: CACHE_V, at: Date.now(), items, categories }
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

    /** Every configured spec, from both files: an entry the CLI wrote to `opencode.json` is just as installed. */
    const specs = async (): Promise<string[]> => {
      const out: string[] = []
      for (const path of await configPaths()) {
        for (const entry of pluginsOf(await fs.readFile(path, "utf8"))) {
          const spec =
            typeof entry === "string"
              ? entry
              : typeof (entry as { package?: unknown })?.package === "string"
                ? (entry as { package: string }).package
                : ""
          if (spec && !out.includes(spec)) out.push(spec)
        }
      }
      return out
    }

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
      const installed = new Set((await specs()).filter((spec) => !spec.startsWith("-")).map(bareSpec))
      const isInstalled = (entry: Entry) => [...installed].some((spec) => samePackage(spec, entry.name))
      const query = filter.query.trim()
      // With a query, the fuzzy order is the ranking. Without one, the user's sort decides.
      const rows = (query ? search(items, query) : sortRows(items, filter.sort, filter.dir))
        .filter((entry) => matches(entry, filter as Filters))
        .filter((entry) => !filter.installed || isInstalled(entry))
        .map((entry) => ({ ...entry, installed: isInstalled(entry) }))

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
            tui: count((entry) => !desktop(entry.surfaces)),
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
      try {
        if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(input.name)) throw new Error("err.badName")
        // Pin the version npm publishes. A bare spec is resolved through this machine's npm mirror at load time, and
        // that mirror's `latest` lags behind npmjs, which is how an update could look done and change nothing.
        const { version } = await npmInfo(input.name)
        if (!version) throw new Error("err.noLatest")
        const spec = `${input.name}@${version}`
        await download(["plugin", "add", spec])
        await patchConfig(await writeTarget(), (src) => (pluginsOf(src).includes(spec) ? src : addEntry(src, spec)), (before) => [...before, spec])
        if (!(await settle(input.name, true, 90_000))) return { ok: false, error: "err.notLoaded" }
        // An installed plugin can still be broken; say so now rather than leaving a silently dead row.
        const loaded = find(await list(), input.name)
        if (!loaded) return { ok: false, error: "err.notLoaded" }
        if (loaded.state.status !== "active") return { ok: false, error: "err.loadFailed" }
        return { ok: true, error: null }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    const uninstall = async (input: { name: string }) => {
      const written = new Map<string, string>()
      let saved: SavedConfig[] = []
      try {
        saved = await readConfigs()
        let lastSpec = ""
        let removed = false
        for (const item of saved) {
          for (;;) {
            const current = await fs.readFile(item.path, "utf8")
            const spec = (pluginsOf(current) as unknown[])
              .filter((entry): entry is string => typeof entry === "string")
              .find((entry) => !entry.startsWith("-") && samePackage(bareSpec(entry), input.name))
            if (!spec) break
            await editConfig(written, item.path, (src) => removeEntry(src, spec), (before) => removeOne(before, spec))
            if ((await fs.readFile(item.path, "utf8")) === current) break
            lastSpec = spec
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
            const current = (find(runtime, spec)?.source.version as string | undefined) ?? null
            const { version, repo } = await npmInfo(name)
            return { name, current, latest: version, repo, pending: Boolean(current && version && newer(version, current)) }
          }),
      )
      return { items }
    }

    const update = async (input: { name: string }) => {
      const written = new Map<string, string>()
      let saved: SavedConfig[] = []
      try {
        if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(input.name)) throw new Error("err.badName")
        saved = await readConfigs()
        const sources = saved
          .map((item) => ({
            path: item.path,
            specs: (pluginsOf(item.src) as unknown[])
              .filter((entry): entry is string => typeof entry === "string")
              .filter((entry) => !entry.startsWith("-") && samePackage(bareSpec(entry), input.name)),
          }))
          .filter((item) => item.specs.length)
        if (!sources.length) throw new Error("err.notConfigured")
        const spec = sources[0].specs[0]
        const before = (find(await list(), spec)?.source.version as string | undefined) ?? null
        // The CLI's own `update` trusts the mirror's `latest` and so finds nothing; the version to move to is the one
        // npmjs publishes, and asking for it by number is what makes the download happen.
        const { version } = await npmInfo(input.name)
        if (!version) throw new Error("err.noLatest")
        const next = `${input.name}@${version}`
        if (sources.every((item) => item.specs.every((entry) => entry === next))) throw new Error("err.alreadyCurrent")
        await download(["plugin", "add", next])
        // Every copy changes to the pinned spec; a file already holding only it is left alone.
        for (const item of sources) {
          if (item.specs.every((entry) => entry === next)) continue
          await editConfig(
            written,
            item.path,
            (src) => {
              let out = src
              for (const old of item.specs) out = removeEntry(out, old)
              return addEntry(out, next)
            },
            (beforeEntries) => [...item.specs.reduce((entries, old) => removeOne(entries, old), beforeEntries), next],
          )
        }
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
      const raw = (await specs()).slice()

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
        let removed = false
        for (const off of [input.spec, `-${input.spec}`, `-${input.id}`, `-${bareSpec(input.spec)}`]) {
          for (const item of saved) {
            for (;;) {
              const current = await fs.readFile(item.path, "utf8")
              if (!(pluginsOf(current) as unknown[]).includes(off)) break
              await editConfig(written, item.path, (src) => removeEntry(src, off), (before) => removeOne(before, off))
              if ((await fs.readFile(item.path, "utf8")) === current) break
              removed = true
            }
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
    type Job = { state: "running" | "done" | "missing"; ok: boolean; error: string | null }
    const jobs = new Map<string, Job>()
    const startJob = (run: (input: { name: string }) => Promise<{ ok: boolean; error: string | null }>) =>
      async (input: { name: string }) => {
        if (mutating) return busy
        mutating = true
        jobs.set(input.name, { state: "running", ok: false, error: null })
        void run(input)
          .catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
          .then((result) => jobs.set(input.name, { state: "done", ok: result.ok, error: result.error }))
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
      job,
    })
  },
})
