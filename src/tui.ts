import type { Context } from "@opencode/plugin/tui/context"
import fs from "node:fs"
import { Market } from "./rpc.ts"
import { search, validPackageName } from "./logic.ts"

const JOB_WAIT_MS = 11 * 60 * 1000
const POLL_MS = 1500

type Entry = {
  name: string
  title: string
  version: string
  owner: string
  description: string
  descriptionZh: string
  stars: number
  downloads: number
  score: number
  category: string
  label: string
  labelZh: string
  keywords: string
  tuiOnly: boolean
  installed: boolean
  health?: string
  pushedAt?: number
}

type NpmHit = {
  name: string
  version: string | null
  description: string
  repo: string | null
  tuiOnly: boolean
  installed: boolean
  downloads?: number
  stars?: number
}

type UpdateInfo = { name: string; current: string | null; latest: string | null; repo: string | null; pending: boolean }
type Job = { state: string; ok: boolean; error: string | null; restart?: boolean }
type Category = { id: string; label: string; labelZh: string; count: number }
type SortField = "score" | "downloads" | "stars" | "recent"

const systemLocale = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || ""
  } catch {
    return ""
  }
}

const language = () => {
  const tag = (process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || systemLocale()).toLowerCase()
  if (!tag.startsWith("zh")) return "en"
  return /^zh[-_](tw|hk|mo)\b|hant/.test(tag) ? "zht" : "zh"
}

const readMessages = (name: string): Record<string, string> => {
  try {
    return JSON.parse(fs.readFileSync(new URL(`../gui/locales/${name}.json`, import.meta.url), "utf8"))
  } catch {
    return {}
  }
}

const messages = (() => {
  const lang = language()
  return { ...readMessages("en"), ...(lang === "en" ? {} : readMessages(lang)) }
})()

const T = (key: string, args?: Record<string, string | number>) => {
  let text = messages[key] ?? key
  if (args) for (const [name, value] of Object.entries(args)) text = text.replaceAll(`{{${name}}}`, String(value))
  return text
}

const clip = (text: string, max: number) => {
  const oneLine = text.replace(/\s+/g, " ").trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine
}

/** Server errors are `err.*` keys; anything else is raw output and is shown as it came. */
const errorText = (error: unknown) => {
  const raw = error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : String(error)
  if (!raw.startsWith("err.")) return raw
  const [key, ...rest] = raw.split(" ")
  return [messages[key] ?? key, ...rest].join(" ")
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const compact = (value: number) =>
  value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}m` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)

const relativeTime = (at?: number): string => {
  if (!at) return ""
  const days = Math.round((Date.now() - at) / 86_400_000)
  const locale = language() === "en" ? "en" : language() === "zh" ? "zh-CN" : "zh-TW"
  try {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
    if (Math.abs(days) < 30) return rtf.format(-days, "day")
    const months = Math.round(days / 30)
    if (Math.abs(months) < 12) return rtf.format(-months, "month")
    return rtf.format(-Math.round(days / 365), "year")
  } catch {
    return ""
  }
}

const healthLabel = (health?: string) =>
  health === "ok" ? T("healthy") : health === "warn" ? T("warn") : health === "danger" ? T("danger") : ""

const categoryLabel = (entry: Entry) => (language() !== "en" ? entry.labelZh || entry.label : entry.label)

/**
 * How well the text itself matches, before popularity is considered. Fuzzy-only hits score 0 here and are added
 * separately, so a short query like "git" cannot pull in half the catalog through loose subsequence matches.
 */
const relevance = (entry: Entry, query: string, tokens: string[]) => {
  const name = entry.name.toLowerCase()
  const title = entry.title.toLowerCase()
  const keywords = entry.keywords.toLowerCase()
  const desc = `${entry.description} ${entry.descriptionZh}`.toLowerCase()
  if (name === query || title === query) return 24
  if (title.startsWith(query) || name.startsWith(query)) return 20
  if (title.includes(query) || name.includes(query)) return 16
  if (tokens.length > 1 && tokens.every((token) => `${name} ${title} ${keywords}`.includes(token))) return 14
  if (keywords.includes(query)) return 10
  if (desc.includes(query)) return 6
  if (tokens.length > 1 && tokens.every((token) => desc.includes(token))) return 4
  return 0
}

/** Popularity and upkeep: what makes one of several similar plugins the better pick. */
const quality = (entry: Entry) => {
  let score = Math.log10((entry.downloads ?? 0) + 10) * 6 + Math.log10((entry.stars ?? 0) + 10) * 5
  if (entry.health === "ok") score += 4
  else if (entry.health === "danger") score -= 8
  if (entry.pushedAt) {
    const days = (Date.now() - entry.pushedAt) / 86_400_000
    if (days <= 30) score += 4
    else if (days <= 90) score += 2
  }
  if (entry.installed) score += 1
  return score
}

/**
 * Search results ordered by text match plus popularity/upkeep. Real substring matches come first; fuzzy matches
 * only fill in when the text itself finds almost nothing (typos), and never for one- or two-letter Latin queries.
 */
const rankEntries = (list: Entry[], query: string): Entry[] => {
  const q = query.trim().toLowerCase()
  if (!q) return list
  const tokens = q.split(/\s+/).filter(Boolean)
  // Two-character CJK words are full words; only short Latin fragments match too much text to trust.
  const shortLatin = /^[a-z0-9]+$/.test(q) && q.length <= 2
  // Short Latin queries must start a word in the name/title: plain substring matching made `gi` match every `plugin`.
  const shortWord = shortLatin ? new RegExp(`(^|[^a-z0-9])${q}`) : null
  const scored = new Map<string, { entry: Entry; rel: number }>()
  for (const entry of list) {
    if (shortWord && !shortWord.test(entry.name.toLowerCase()) && !shortWord.test(entry.title.toLowerCase())) continue
    const rel = relevance(entry, q, tokens)
    if (rel > 0 && (!shortLatin || rel >= 16)) scored.set(entry.name, { entry, rel })
  }
  if (!shortLatin && scored.size < 2) {
    for (const entry of search(list, query).slice(0, 10)) {
      if (!scored.has(entry.name)) scored.set(entry.name, { entry, rel: 2 })
    }
  }
  return [...scored.values()]
    .map(({ entry, rel }) => ({ entry, score: rel + quality(entry) }))
    .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
    .map((item) => item.entry)
}

export default {
  id: "plugin-market.tui",
  async setup(context: Context) {
    const rpc = context.client.rpc(Market)
    const ui = context.ui

    let entries: Entry[] | null = null
    let updates: UpdateInfo[] | null = null
    let updatesAt = 0
    let categories: Category[] = []
    const UPDATES_TTL_MS = 5 * 60 * 1000
    const filters: { category: string | null; health: string | null; minStars: number | null; sort: SortField } = {
      category: null,
      health: null,
      minStars: null,
      sort: "score",
    }

    // Modal APIs replace the previous dialog, so a loading select stays on screen until the operation's next dialog opens.
    const loading = (title: string, message = T("cli.loading")) => {
      void ui.dialog.select({ title, placeholder: " ", options: [{ title: message, value: "__loading" }] }).catch(() => {})
    }
    const withLoading = async <T>(title: string, task: () => Promise<T>): Promise<T> => {
      loading(title)
      return await task()
    }
    const notice = (title: string, message: string) => ui.dialog.alert({ title, message })

    // Native confirm focuses its confirm button, so installs ask through a select whose first option is Cancel.
    const confirmInstall = async (name: string, version: string | null, unlisted = false) => {
      const label = version ? `${name}@${version}` : name
      const risk = `${unlisted ? `${T("cli.npmSource")} ` : ""}${T("cli.confirmRisk")}`
      const picked = await ui.dialog.select<string>({
        title: T("confirmTitle"),
        placeholder: T("cli.confirmHint"),
        options: [
          { title: T("cancel"), value: "cancel", description: T("cli.back") },
          { title: T("confirmOk"), value: "confirm", description: `${label} · ${risk}` },
        ],
      })
      return picked === "confirm"
    }

    const loadEntries = async (refresh = false): Promise<Entry[]> => {
      if (!refresh && entries) return entries
      const result = (await rpc.market({
        query: "",
        installed: false,
        category: filters.category,
        health: filters.health,
        // Terminal UI compatibility: API v2/both and a surface the CLI can render, including TUI-only plugins.
        opencode: "tui",
        days: null,
        minStars: filters.minStars,
        sort: filters.sort,
        dir: "desc",
        hidden: [],
        only: null,
        offset: 0,
        limit: 5000,
        refresh,
      })) as { items: Entry[]; categories?: Category[] }
      entries = result.items
      if (result.categories?.length) categories = result.categories
      updates = null
      updatesAt = 0
      return entries
    }

    const filterActive = () => filters.category !== null || filters.health !== null || filters.minStars !== null || filters.sort !== "score"
    const filterCount = () =>
      [filters.category, filters.health, filters.minStars, filters.sort !== "score" ? "sort" : null].filter((value) => value !== null).length
    const sortLabel = (sort: SortField) =>
      sort === "downloads" ? T("byDownloads") : sort === "stars" ? T("byStars") : sort === "recent" ? T("byRecent") : T("byScore")
    const filterSummary = () => {
      const parts: string[] = []
      if (filters.category) {
        const item = categories.find((entry) => entry.id === filters.category)
        parts.push(item ? (language() !== "en" ? item.labelZh || item.label : item.label) : filters.category)
      }
      if (filters.health) parts.push(healthLabel(filters.health))
      if (filters.minStars) parts.push(`${filters.minStars}+★`)
      if (filters.sort !== "score") parts.push(sortLabel(filters.sort))
      return parts.join(" · ")
    }

    const filtersFlow = async () => {
      if (!categories.length) {
        try {
          await withLoading(T("filters"), () => loadEntries())
        } catch (error) {
          await notice(T("title"), errorText(error))
          return
        }
      }
      for (;;) {
        const mark = (on: boolean) => (on ? "✓ " : "")
        const options: Array<{ title: string; value: string; category?: string }> = []
        options.push({ title: `${mark(filters.category === null)}${T("allCategories")}`, value: "category:", category: T("category") })
        for (const item of categories) {
          const label = language() !== "en" ? item.labelZh || item.label : item.label
          options.push({
            title: `${mark(filters.category === item.id)}${label} (${item.count})`,
            value: `category:${item.id}`,
            category: T("category"),
          })
        }
        options.push({ title: `${mark(filters.health === null)}${T("any")}`, value: "health:", category: T("health") })
        for (const [id, label] of [
          ["ok", T("healthy")],
          ["warn", T("warn")],
          ["danger", T("danger")],
        ] as const) {
          options.push({ title: `${mark(filters.health === id)}${label}`, value: `health:${id}`, category: T("health") })
        }
        options.push({ title: `${mark(filters.minStars === null)}${T("any")}`, value: "stars:", category: T("starsTitle") })
        for (const n of [10, 100, 1000]) {
          options.push({ title: `${mark(filters.minStars === n)}${n}+`, value: `stars:${n}`, category: T("starsTitle") })
        }
        for (const id of ["score", "downloads", "stars", "recent"] as const) {
          options.push({ title: `${mark(filters.sort === id)}${sortLabel(id)}`, value: `sort:${id}`, category: T("sortField") })
        }
        if (filterActive()) options.push({ title: T("clear"), value: "clear" })
        options.push({ title: T("done"), value: "done" })
        const summary = filterSummary()
        const picked = await ui.dialog.select<string>({
          title: summary ? `${T("filters")} · ${summary}` : T("filters"),
          placeholder: T("cli.filtersHint"),
          options,
        })
        if (!picked || picked === "done") return
        if (picked === "clear") {
          filters.category = null
          filters.health = null
          filters.minStars = null
          filters.sort = "score"
        } else {
          const [key, value] = picked.split(":")
          if (key === "category") filters.category = value || null
          else if (key === "health") filters.health = value || null
          else if (key === "stars") filters.minStars = value ? Number(value) : null
          else if (key === "sort") filters.sort = (value || "score") as SortField
        }
        entries = null
      }
    }

    const loadUpdates = async (force = false): Promise<UpdateInfo[]> => {
      if (!force && updates && Date.now() - updatesAt < UPDATES_TTL_MS) return updates
      const result = (await rpc.updates({})) as { items: UpdateInfo[] }
      updates = result.items
      updatesAt = Date.now()
      return updates
    }

    const waitJob = async (name: string): Promise<Job> => {
      const deadline = Date.now() + JOB_WAIT_MS
      for (;;) {
        await sleep(POLL_MS)
        const job = (await rpc.job({ name })) as unknown as Job
        if (job.state === "done" || job.state === "missing") return job
        if (Date.now() >= deadline) return { state: "done", ok: false, error: "err.jobTimeout" }
      }
    }

    const runJob = async (method: "install" | "update", name: string, verb: string) => {
      const result = await withLoading(T(verb, { name }), async () => {
        try {
          const started = (await (method === "install" ? rpc.install({ name }) : rpc.update({ name }))) as {
            ok: boolean
            error: string | null
          }
          if (!started.ok) return { ok: false, error: errorText(started.error ?? "") || T("failed"), restart: false }
          return await waitJob(name)
        } catch (error) {
          return { ok: false, error: errorText(error), restart: false }
        }
      })
      if (!result.ok) return notice(T("title"), result.error || T("failed"))
      entries = null
      updates = null
      updatesAt = 0
      const done =
        method === "install"
          ? result.restart
            ? "cli.tuiRestart"
            : "cli.installedOk"
          : result.restart
            ? "cli.updatedRestart"
            : "cli.updatedOk"
      await notice(T("title"), T(done, { name }))
    }

    const entrySummary = (entry: Entry) => {
      const text = language() !== "en" ? entry.descriptionZh || entry.description : entry.description
      const name = entry.version ? `${entry.name}@${entry.version}` : entry.name
      const meta = [
        entry.downloads ? `↓${compact(entry.downloads)}` : "",
        entry.stars ? `★${compact(entry.stars)}` : "",
        relativeTime(entry.pushedAt),
        healthLabel(entry.health),
      ].filter(Boolean)
      const tag = entry.tuiOnly ? ` · ${T("tuiOnly")}` : ""
      return `${name}${meta.length ? ` · ${meta.join(" · ")}` : ""}${tag} — ${clip(text, 70)}`
    }

    const entryDetails = (entry: Entry) => {
      const text = language() !== "en" ? entry.descriptionZh || entry.description : entry.description
      return [
        `${entry.name}${entry.version ? `@${entry.version}` : ""}`,
        text,
        "",
        `${T("byDownloads")}: ${compact(entry.downloads)} · ${T("byStars")}: ${compact(entry.stars)}`,
        `${T("health")}: ${healthLabel(entry.health) || "-"} · ${T("recent")}: ${relativeTime(entry.pushedAt) || "-"}`,
        `${T("category")}: ${categoryLabel(entry) || "-"}${entry.tuiOnly ? ` · ${T("tuiOnly")}` : ""}`,
      ].join("\n")
    }

    const pickEntry = async (list: Entry[], initial = ""): Promise<Entry | undefined> => {
      const pool = initial ? rankEntries(list, initial) : list
      if (!pool.length) {
        await ui.dialog.alert({ title: T("title"), message: T("empty") })
        return undefined
      }
      const byName = new Map(pool.map((entry) => [entry.name, entry]))
      const options = pool.map((entry) => ({
        title: `${entry.title}${entry.installed ? " ✓" : ""}`,
        value: entry.name,
        description: entrySummary(entry),
      }))
      const optionByName = new Map(options.map((option) => [option.value, option]))
      const picked = await ui.dialog.select<string>({
        title: `${T("title")} (${pool.length})${filterActive() ? ` · ${filterSummary()}` : ""}`,
        placeholder: T("cli.browseHint"),
        options,
        search: (needle) => {
          const query = needle.trim()
          if (!query) return options
          const ranked = rankEntries(pool, query)
          return ranked.map((entry, index) => {
            const option = optionByName.get(entry.name)!
            return index === 0 ? { ...option, footer: T("cli.bestMatch") } : option
          })
        },
      })
      return picked ? byName.get(picked) : undefined
    }

    const entryAction = async (entry: Entry) => {
      for (;;) {
        const pendingUpdate = entry.installed
          ? (await loadUpdates().catch(() => [])).find((item) => item.name === entry.name && item.pending)
          : undefined
        const actions: Array<{ title: string; value: string; description?: string }> = []
        if (!entry.installed) actions.push({ title: T("install"), value: "install", description: `${entry.name}@${entry.version}` })
        if (entry.installed) actions.push({ title: T("uninstall"), value: "uninstall", description: entry.name })
        if (pendingUpdate?.latest) actions.push({ title: `${T("update")} → ${pendingUpdate.latest}`, value: "update" })
        actions.push({ title: T("cli.details"), value: "details" })
        actions.push({ title: T("cli.back"), value: "back" })
        const choice = await ui.dialog.select<string>({
          title: `${entry.title} (${entry.name}@${entry.version})`,
          placeholder: T("cli.action"),
          options: actions,
        })
        if (choice === "details") {
          await notice(entry.title, entryDetails(entry))
          continue
        }
        if (choice === "install") {
          if (await confirmInstall(entry.name, entry.version)) await runJob("install", entry.name, "cli.installing")
        } else if (choice === "uninstall") {
          const ok = await ui.dialog.confirm({
            title: T("cli.uninstallTitle", { name: entry.name }),
            message: T("cli.uninstallBody"),
            label: { confirm: T("uninstall"), cancel: T("cancel") },
          })
          if (!ok) continue
          const result = await withLoading(T("cli.uninstallTitle", { name: entry.name }), async () => {
            try {
              return (await rpc.uninstall({ name: entry.name })) as { ok: boolean; error: string | null }
            } catch (error) {
              return { ok: false, error: errorText(error) }
            }
          })
          if (!result.ok) {
            await notice(T("title"), errorText(result.error ?? "") || T("failed"))
            return
          }
          entries = null
          updates = null
          updatesAt = 0
          await notice(T("title"), T("cli.uninstalledOk", { name: entry.name }))
        } else if (choice === "update" && pendingUpdate?.latest) {
          const ok = await ui.dialog.confirm({
            title: T("cli.updateTitle", { name: entry.name }),
            message: `${entry.version} → ${pendingUpdate.latest}`,
            label: { confirm: T("update"), cancel: T("cancel") },
          })
          if (ok) await runJob("update", entry.name, "cli.updating")
        }
        return
      }
    }

    const browse = async (initial = "") => {
      let list = await withLoading(T("cli.browse"), () => loadEntries())
      for (;;) {
        const entry = await pickEntry(list, initial)
        if (!entry) return
        await entryAction(entry)
        if (!entries) list = await withLoading(T("cli.browse"), () => loadEntries())
      }
    }

    const installedFlow = async () => {
      const { list, current } = await withLoading(T("installedOnly"), async () => {
        const list = (await rpc.market({
          query: "",
          installed: true,
          category: null,
          health: null,
          opencode: null,
          days: null,
          minStars: null,
          sort: "score",
          dir: "desc",
          hidden: [],
          only: null,
          offset: 0,
          limit: 5000,
          refresh: false,
        })) as { items: Entry[] }
        const current = await loadUpdates()
        return { list, current }
      })
      const rows = [...list.items]
      const seen = new Set(rows.map((entry) => entry.name))
      // Plugins installed by npm search or by package name are not in the catalog; still let them update/uninstall here.
      for (const item of current) {
        if (seen.has(item.name)) continue
        seen.add(item.name)
        rows.push({
          name: item.name,
          title: item.name,
          version: item.current ?? "",
          owner: "",
          description: T("cli.npmSource"),
          descriptionZh: T("cli.npmSource"),
          stars: 0,
          downloads: 0,
          score: 0,
          category: "",
          label: "",
          labelZh: "",
          keywords: "",
          tuiOnly: false,
          installed: true,
        })
      }
      if (!rows.length) return void (await ui.dialog.alert({ title: T("installedOnly"), message: T("empty") }))
      const latest = new Map(current.map((item): [string, string | null] => [item.name, item.current]))
      const pending = new Map(current.filter((item) => item.pending).map((item): [string, UpdateInfo] => [item.name, item]))
      const options = rows.map((entry) => {
        const update = pending.get(entry.name)
        return {
          title: `${entry.title} v${latest.get(entry.name) ?? entry.version}${update?.latest ? ` → ${update.latest}` : ""}`,
          value: entry.name,
          description: entrySummary(entry),
        }
      })
      if (pending.size) {
        options.unshift({
          title: `${T("updateAll")} (${pending.size})`,
          value: "__update_all",
          description: T("updatesN", { n: pending.size }),
        })
      }
      const optionByName = new Map(options.map((option) => [option.value, option]))
      const selected = await ui.dialog.select<string>({
        title: `${T("installedOnly")} (${rows.length})${pending.size ? ` · ${T("updatesN", { n: pending.size })}` : ""}`,
        placeholder: T("searchHint"),
        options,
        search: (needle) => {
          const query = needle.trim()
          if (!query) return options
          const ranked = rankEntries(rows, query)
          return ranked.map((entry) => optionByName.get(entry.name)!).filter(Boolean)
        },
      })
      if (selected === "__update_all") {
        const ok = await ui.dialog.confirm({
          title: T("updateAll"),
          message: T("updatesN", { n: pending.size }),
          label: { confirm: T("updateAll"), cancel: T("cancel") },
        })
        if (!ok) return
        for (const item of pending.values()) await runJob("update", item.name, "cli.updating")
        return
      }
      const entry = rows.find((row) => row.name === selected)
      if (entry) await entryAction(entry)
    }

    const searchNpmFlow = async () => {
      const query = await ui.dialog.prompt({ title: T("cli.searchNpm"), description: T("cli.npmPrompt"), placeholder: "memory" })
      if (query === undefined) return
      const needle = query.trim()
      if (!needle) return
      // An exact package name is also a valid query: when npm search finds nothing (or misses it), offer a direct install.
      const direct = validPackageName(needle)
      // Only offer a direct install for a package-looking name, not an ordinary search word such as "nothing".
      const looksLikePackage = direct && (/opencode/i.test(needle) || needle.startsWith("@"))
      const result = await withLoading(
        T("cli.searchNpm"),
        async () => (await rpc.npmSearch({ query: needle, limit: 20, offset: 0 })) as unknown as { items: NpmHit[] },
      )
      if (!result.items.length) {
        if (!looksLikePackage) return void (await ui.dialog.alert({ title: T("cli.searchNpm"), message: T("cli.npmEmpty") }))
        if (await confirmInstall(needle, null, true)) await runJob("install", needle, "cli.installing")
        return
      }
      const options = result.items.map((hit) => ({
        title: `${hit.name}${hit.version ? `@${hit.version}` : ""}${hit.installed ? " ✓" : ""}${hit.tuiOnly ? ` · ${T("tuiOnly")}` : ""}`,
        value: hit.name,
        description: [
          hit.downloads ? `↓${compact(hit.downloads)}` : "",
          hit.stars ? `★${compact(hit.stars)}` : "",
          T("cli.npmSource"),
          clip(hit.description, 70),
        ]
          .filter(Boolean)
          .join(" · "),
      }))
      if (looksLikePackage && !result.items.some((hit) => hit.name === needle)) {
        options.unshift({ title: T("cli.installExact", { name: needle }), value: "__direct__", description: T("cli.npmSource") })
      }
      for (;;) {
        const picked = await ui.dialog.select<string>({
          title: `${T("cli.searchNpm")} (${result.items.length})`,
          placeholder: T("cli.browseHint"),
          options,
          search: (needle, current) => {
            const query = needle.trim().toLowerCase()
            if (!query) return current
            return current.filter(
              (option) =>
                option.value.toLowerCase().includes(query) ||
                option.title.toLowerCase().includes(query) ||
                (option.description ?? "").toLowerCase().includes(query),
            )
          },
        })
        if (!picked) return
        if (picked === "__direct__") {
          if (!(await confirmInstall(needle, null, true))) continue
          await runJob("install", needle, "cli.installing")
          return
        }
        const hit = result.items.find((item) => item.name === picked)
        if (!hit) return
        // Cancelling or pressing Esc on confirmation goes back to these results, not to the main menu.
        if (!(await confirmInstall(hit.name, hit.version, true))) continue
        await runJob("install", hit.name, "cli.installing")
        return
      }
    }

    const open = async (input?: string) => {
      const initial = typeof input === "string" ? input.trim() : ""
      if (initial) {
        try {
          await browse(initial)
        } catch (error) {
          await notice(T("title"), errorText(error))
        }
        return
      }
      for (;;) {
        const active = filterCount()
        const choice = await ui.dialog.select<string>({
          title: T("cli.title"),
          options: [
            { title: filterActive() ? `${T("cli.browse")} · ${filterSummary()}` : T("cli.browse"), value: "browse" },
            { title: T("installedOnly"), value: "installed" },
            { title: active ? `${T("filters")} (${active})` : T("filters"), value: "filters" },
            { title: T("cli.searchNpm"), value: "npm" },
            { title: T("refresh"), value: "refresh" },
          ],
        })
        if (!choice) return
        try {
          if (choice === "browse") await browse()
          else if (choice === "installed") await installedFlow()
          else if (choice === "filters") await filtersFlow()
          else if (choice === "npm") await searchNpmFlow()
          else if (choice === "refresh") {
            const failure = await withLoading(T("refresh"), async () => {
              try {
                await loadEntries(true)
                await loadUpdates(true)
                return null
              } catch (error) {
                return errorText(error)
              }
            })
            await notice(T("title"), failure ?? T("cli.refreshDone"))
          }
        } catch (error) {
          await notice(T("title"), errorText(error))
        }
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "plugin-market.tui.open",
          title: T("command"),
          description: T("cli.browseHint"),
          group: T("cli.group"),
          palette: true,
          slash: { name: "market", arguments: true },
          run: async (input) => {
            await open(input)
          },
        },
      ],
    }))
  },
}
