import { Plugin } from "@opencode/plugin"
import { Market } from "./rpc.js"
import { addEntry, core, localSpec, pluginsOf, removeEntry, samePackage, search } from "./logic.js"
import fs from "node:fs/promises"
import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"

const SELF = "plugin-market"
// OpenDock moved its index into the site repo as a snapshot; the old /zh/plugins-index.json now 404s.
// Two hosts serve the same file: jsDelivr first, raw GitHub second, so one CDN having a bad day is not an outage.
const SOURCES = [
  "https://cdn.jsdelivr.net/gh/qunqin24/opendock@main/src/data/plugins.json",
  "https://raw.githubusercontent.com/qunqin24/opendock/main/src/data/plugins.json",
]
const CACHE_MS = 12 * 60 * 60 * 1000
// Bump when the shape of a cached entry changes, so an old cache is refetched instead of read.
const CACHE_V = 3

const configDir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode")
const cachePath = join(configDir, SELF, ".catalog.json")

type Entry = {
  name: string
  title: string
  description: string
  stars: number
  downloads: number
  score: number
  category: string
  opencode: string | null
  health: string
  pushedAt: number
  keywords: string
}

type ToggleRow = {
  id: string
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
  offset: number
  limit: number
}

const CATEGORY_LABELS: Record<string, string> = {
  auth: "认证与凭证",
  memory: "记忆与上下文",
  mcp: "MCP 集成",
  git: "Git 与版本控制",
  agents: "智能体编排",
  tools: "工具与命令",
  lsp: "代码智能",
  observability: "可观测与分析",
  providers: "模型接入",
  notify: "通知与集成",
  ui: "界面与主题",
  infra: "沙箱与基础设施",
  sandbox: "沙箱与基础设施",
  testing: "测试与质量",
  other: "其他",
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

const bareSpec = (spec: string) => spec.replace(/@[^@/]*$/, "")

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
async function patchConfig(path: string, edit: (src: string) => string, expect: (before: unknown[]) => unknown[]): Promise<void> {
  const before = await fs.readFile(path, "utf8")
  const after = edit(before)
  if (after === before) return
  const sorted = (entries: unknown[]) => entries.map(stable).sort()
  if (JSON.stringify(sorted(pluginsOf(after))) !== JSON.stringify(sorted(expect(pluginsOf(before)))))
    throw new Error("改写后的配置校验失败，已放弃写入")
  await fs.writeFile(`${path}.toggle-backup`, before)
  await fs.writeFile(path, after)
}

/** Where a new entry goes: the file that already lists plugins, so the two files do not drift apart. */
async function writeTarget(): Promise<string> {
  const paths = await configPaths()
  if (!paths.length) throw new Error("找不到 opencode 配置文件")
  for (const path of paths) if (pluginsOf(await fs.readFile(path, "utf8")).length) return path
  return paths[0]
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
  const match = url.match(/github\.com[/:]([^/]+\/[^/#]+)/i)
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
  latestCache.set(name, next)
  return next
}

/* ---------- catalog ---------- */

async function readCatalog(): Promise<{ at: number; items: Entry[] }> {
  let cached: { at: number; items: Entry[] } | undefined
  try {
    const value = JSON.parse(await fs.readFile(cachePath, "utf8"))
    if (value.v === CACHE_V && Array.isArray(value.items)) cached = value
  } catch {}
  if (cached && Date.now() - cached.at < CACHE_MS) return cached
  try {
    return await downloadCatalog()
  } catch (error) {
    // The index has moved hosts once already. A stale catalog beats an empty page.
    if (cached) return cached
    throw error
  }
}

async function downloadCatalog(): Promise<{ at: number; items: Entry[] }> {
  let failure = ""
  for (const source of SOURCES) {
    try {
      const res = await fetch(source, { signal: AbortSignal.timeout(20_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = (await res.json()) as { plugins?: Array<Record<string, unknown>> }
      const raw = Array.isArray(body) ? (body as Array<Record<string, unknown>>) : (body.plugins ?? [])
      if (!raw.length) throw new Error("插件目录为空")
      const items: Entry[] = raw.map((entry) => ({
        name: String(entry.name ?? ""),
        title: String(entry.title ?? entry.name ?? ""),
        description: String(entry.descriptionZh || entry.description || ""),
        stars: Number(entry.stars ?? 0),
        downloads: Number(entry.downloadsMonth ?? 0),
        score: Number(entry.score ?? 0),
        category: String(entry.category ?? ""),
        opencode: (entry.opencode as string | null) ?? null,
        health: String(entry.healthLevel ?? ""),
        pushedAt: Date.parse(String(entry.pushedAt ?? "")) || 0,
        keywords: Array.isArray(entry.keywords) ? entry.keywords.join(" ").toLowerCase() : "",
      }))
      const next = { v: CACHE_V, at: Date.now(), items }
      // A failed write costs the next start a download, nothing more.
      await fs.mkdir(join(configDir, SELF), { recursive: true }).catch(() => {})
      await fs.writeFile(cachePath, JSON.stringify(next)).catch(() => {})
      return next
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(`插件目录下载失败：${failure}`)
}

const today = () => Math.floor(Date.now() / 86_400_000) * 86_400_000

const matches = (entry: Entry, filter: Filter) => {
  if (filter.category && entry.category !== filter.category) return false
  if (filter.health && entry.health !== filter.health) return false
  if (filter.opencode === "v2" && entry.opencode !== "v2" && entry.opencode !== "both") return false
  if (filter.opencode === "v1" && entry.opencode !== "v1" && entry.opencode !== "both") return false
  if (filter.opencode === "none" && entry.opencode !== null) return false
  // Whole days, like the site: a date is in the window when its own day is, whatever the clock time now.
  if (filter.days && entry.pushedAt < today() - filter.days * 86_400_000) return false
  if (filter.minStars && entry.stars < filter.minStars) return false
  return true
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

async function runCli(args: string[]): Promise<void> {
  let failure = ""
  for (const bin of await cliCandidates()) {
    try {
      await fs.access(bin)
    } catch {
      continue
    }
    const result = await new Promise<{ code: number; output: string }>((resolve) => {
      // The market compares versions on npmjs, so the CLI must install from the same registry. The user's own
      // registry may be a mirror that lags or, as seen here, answers 500 for a scoped package.
      // The market compares versions on npmjs, so the CLI must install from the same registry. The user's own
      // registry may be a mirror that lags or, as seen here, answers 500 for a scoped package. Both spellings, because
      // which one the bundled runtime reads is not documented.
      const child = spawn(bin, args, {
        env: {
          ...process.env,
          npm_config_registry: "https://registry.npmjs.org",
          NPM_CONFIG_REGISTRY: "https://registry.npmjs.org",
        },
      })
      let output = ""
      // Without this the app would spin forever when the registry stops answering.
      const timer = setTimeout(() => {
        child.kill()
        resolve({ code: 1, output: `${output}\n命令超过 120 秒没有完成，已放弃` })
      }, 120_000)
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
    failure = result.output.trim() || `退出码 ${result.code}`
    // A missing binary reads differently from a failed install; only the former is worth retrying.
    if (!/ENOENT/.test(result.output)) throw new Error(failure)
  }
  throw new Error(failure || "找不到 opencode 命令行")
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
        return bareSpec(target) === bareSpec(spec) || bareSpec(target).endsWith(bareSpec(spec))
      })

    /** Waits until the runtime agrees that a spec is loaded (or gone), so the list never shows a stale answer. */
    const settle = async (spec: string, present: boolean, timeout: number) => {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        if (Boolean(find(await list(), spec)) === present) return
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
    }

    /** Waits for the runtime to report a version other than `before`, so a reload in flight is not read as a failure. */
    const waitVersion = async (spec: string, before: string | null, timeout: number) => {
      const deadline = Date.now() + timeout
      let current = before
      while (Date.now() < deadline) {
        current = (find(await list(), spec)?.source.version as string | undefined) ?? current
        if (!before || current !== before) break
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      return current
    }

    const market = async (filter: Filter) => {
      const { at, items } = await readCatalog()
      const installed = new Set((await specs()).filter((spec) => !spec.startsWith("-")).map(bareSpec))
      const isInstalled = (entry: Entry) => [...installed].some((spec) => samePackage(spec, entry.name))
      // The category id is not what people type; index the label they see in the filter list instead.
      const docs = items.map((entry) => ({ ...entry, label: CATEGORY_LABELS[entry.category] ?? entry.category }))
      const query = filter.query.trim()
      const rows = (query ? search(docs, query) : docs)
        .filter((entry) => matches(entry, filter))
        .filter((entry) => !filter.installed || isInstalled(entry))
        .map(({ label, ...entry }) => ({ ...entry, installed: isInstalled(entry) }))
      // With a query, the fuzzy order is the ranking. Without one, keep the site's composite score.
      if (!query) rows.sort((a, b) => b.score - a.score)

      // Counts come from the whole catalog, as the site shows them, not from the current search.
      const count = (test: (entry: Entry) => boolean) => items.filter(test).length
      const categories = [...new Set(items.map((entry) => entry.category))]
        .map((id) => ({ id, label: CATEGORY_LABELS[id] ?? id, count: count((entry) => entry.category === id) }))
        .sort((a, b) => b.count - a.count)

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
            v2: count((entry) => entry.opencode === "v2" || entry.opencode === "both"),
            v1: count((entry) => entry.opencode === "v1" || entry.opencode === "both"),
            none: count((entry) => entry.opencode === null),
          },
          days: {
            d7: count((entry) => entry.pushedAt >= today() - 7 * 86_400_000),
            d30: count((entry) => entry.pushedAt >= today() - 30 * 86_400_000),
            d180: count((entry) => entry.pushedAt >= today() - 180 * 86_400_000),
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
      const saved = await Promise.all(
        (await configPaths()).map(async (path) => ({ path, src: await fs.readFile(path, "utf8") })),
      )
      try {
        await runCli(args)
      } finally {
        for (const { path, src } of saved) await fs.writeFile(path, src).catch(() => {})
      }
    }

    const install = async (input: { name: string }) => {
      try {
        if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(input.name)) throw new Error("包名不合法，已放弃安装")
        // Pin the version npm publishes. A bare spec is resolved through this machine's npm mirror at load time, and
        // that mirror's `latest` lags behind npmjs, which is how an update could look done and change nothing.
        const { version } = await npmInfo(input.name)
        const spec = version ? `${input.name}@${version}` : input.name
        await download(["plugin", "add", spec])
        await patchConfig(await writeTarget(), (src) => (pluginsOf(src).includes(spec) ? src : addEntry(src, spec)), (before) => [...before, spec])
        await settle(input.name, true, 90_000)
        // An installed plugin can still be broken; say so now rather than leaving a silently dead row.
        const loaded = find(await list(), input.name)
        if (!loaded) return { ok: false, error: "安装完成，但服务端没有加载它（可能需要重启）" }
        if (loaded.state.status !== "active") return { ok: false, error: `已安装，但加载失败：${loaded.state.error ?? "未知原因"}` }
        return { ok: true, error: null }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    const uninstall = async (input: { name: string }) => {
      try {
        const spec = (await specs()).find(
          (candidate) => !candidate.startsWith("-") && samePackage(bareSpec(candidate), input.name),
        )
        if (!spec) throw new Error("配置里没有这个插件")
        const path = await fileWith(spec)
        if (!path) throw new Error("配置里没有这个插件")
        // Removing the line is all it takes; the download cache is left alone, so a reinstall is instant.
        await patchConfig(path, (src) => removeEntry(src, spec), (before) => before.filter((entry) => entry !== spec))
        await settle(spec, false, 20_000)
        return { ok: true, error: null }
      } catch (error) {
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
            return { name, current, latest: version, repo }
          }),
      )
      return { items }
    }

    const update = async (input: { name: string }) => {
      try {
        if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(input.name)) throw new Error("包名不合法，已放弃更新")
        const spec = (await specs()).find(
          (candidate) => !candidate.startsWith("-") && samePackage(bareSpec(candidate), input.name),
        )
        if (!spec) throw new Error("配置里没有这个插件")
        const path = await fileWith(spec)
        if (!path) throw new Error("配置里没有这个插件")
        const before = (find(await list(), spec)?.source.version as string | undefined) ?? null
        // The CLI's own `update` trusts the mirror's `latest` and so finds nothing; the version to move to is the one
        // npmjs publishes, and asking for it by number is what makes the download happen.
        const { version } = await npmInfo(input.name)
        if (!version) throw new Error("查不到 npm 上的最新版本，请稍后再试")
        const next = `${input.name}@${version}`
        if (next === spec) throw new Error(`已经是 ${version}，不需要更新`)
        await download(["plugin", "add", next])
        // One line changes: the old spec becomes the pinned new one, in the file that held it.
        await patchConfig(
          path,
          (src) => addEntry(removeEntry(src, spec), next),
          (before) => [...before.filter((entry) => entry !== spec), next],
        )
        const after = await waitVersion(next, before, 20_000)
        const loaded = find(await list(), input.name)
        if (loaded && loaded.state.status !== "active") {
          return { ok: false, error: `已更新，但加载失败：${loaded.state.error ?? "未知原因"}` }
        }
        if (before && after === before) return { ok: false, error: `版本仍是 ${after}，更新没有生效` }
        return { ok: true, error: null }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    /** Package name -> one-line description, from the catalog this plugin already downloads. */
    const describeFrom = async () => {
      const about = new Map<string, string>()
      try {
        for (const entry of (await readCatalog()).items) about.set(entry.name, entry.description)
      } catch {
        // Descriptions are decoration; a catalog outage must not hide the plugin list.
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
      const disabled = new Map<string, string>()
      for (const spec of raw) if (spec.startsWith("-")) disabled.set(spec.slice(1), spec)
      const describe = await describeFrom()

      const plugins: ToggleRow[] = []
      for (const spec of raw) {
        if (spec.startsWith("-")) continue
        const match = find(runtime, spec)
        // A disabled plugin has no runtime entry, so its "-id" line is the only link to it.
        const id = match?.id ?? [...disabled.keys()].find((d) => bareSpec(spec) === d || bareSpec(spec).endsWith(d)) ?? (bareSpec(spec).split("/").pop() ?? spec)
        if (id === SELF || id === "opencode-plugin-market") continue
        const off = disabled.get(id)
        plugins.push({
          id,
          label: match?.id ?? id,
          version: (match?.source.version as string | undefined) ?? null,
          description: describe(spec),
          enabled: !off,
          status: off ? "off" : match?.state.status === "active" ? "active" : "failed",
          error: match?.state.error ?? null,
          toggleable: Boolean(match) || Boolean(off),
        })
        if (off) disabled.delete(id)
      }
      for (const [id, spec] of disabled) {
        if (id === SELF || id === "opencode-plugin-market") continue
        plugins.push({
          id,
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
    const settleById = async (id: string, enabled: boolean) => {
      const deadline = Date.now() + 6000
      while (Date.now() < deadline) {
        if ((await list()).some((plugin) => plugin.id === id) === enabled) return
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }

    const setEnabled = async (input: { id: string; enabled: boolean }) => {
      try {
        const entry = `-${input.id}`
        // The "-id" line lives as near as possible to the entry it disables: same file, added last.
        if (input.enabled) {
          const path = await fileWith(entry)
          if (!path) return { ok: true, error: null }
          await patchConfig(path, (src) => removeEntry(src, entry), (before) => before.filter((e) => e !== entry))
        } else {
          // A "-id" must sit after its package to take effect, so it goes in the file that lists that package.
          const path = await fileListing(input.id)
          await patchConfig(path, (src) => (pluginsOf(src).includes(entry) ? src : addEntry(src, entry)), (before) => [...before, entry])
        }
        await settleById(input.id, input.enabled)
        return { ok: true, error: null }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    // install, uninstall, update and a plugin switch all rewrite the same config. One at a time, or two writes interleave.
    let mutating = false
    const busy = { ok: false, error: "已有安装、卸载、更新或开关正在进行中，请稍等" }
    const once = <I, R>(run: (input: I) => Promise<R>, idle: R) => async (input: I) => {
      if (mutating) return idle
      mutating = true
      try {
        return await run(input)
      } finally {
        mutating = false
      }
    }

    await ctx.rpc.register(Market, {
      market,
      updates,
      toggles,
      install: once(install, busy),
      uninstall: once(uninstall, busy),
      update: once(update, busy),
      setEnabled: once(setEnabled, busy),
    })
  },
})
