import type { Context } from "@opencode/plugin/tui/context"
import fs from "node:fs"
import { Market } from "./rpc.ts"
import { search } from "./logic.ts"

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
}

type NpmHit = {
  name: string
  version: string | null
  description: string
  repo: string | null
  tuiOnly: boolean
  installed: boolean
}

type UpdateInfo = { name: string; current: string | null; latest: string | null; repo: string | null; pending: boolean }
type Job = { state: string; ok: boolean; error: string | null; restart?: boolean }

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

export default {
  id: "plugin-market.tui",
  async setup(context: Context) {
    const rpc = context.client.rpc(Market)
    const ui = context.ui

    let entries: Entry[] | null = null
    let updates: UpdateInfo[] | null = null

    const toast = (message: string, variant: "info" | "success" | "warning" | "error" = "info") =>
      ui.toast.show({ title: T("title"), message, variant })

    const loadEntries = async (refresh = false): Promise<Entry[]> => {
      if (!refresh && entries) return entries
      const result = (await rpc.market({
        query: "",
        installed: false,
        category: null,
        health: null,
        // Terminal UI compatibility: API v2/both and a surface the CLI can render, including TUI-only plugins.
        opencode: "tui",
        days: null,
        minStars: null,
        sort: "score",
        dir: "desc",
        hidden: [],
        only: null,
        offset: 0,
        limit: 5000,
        refresh,
      })) as { items: Entry[] }
      entries = result.items
      updates = null
      return entries
    }

    const loadUpdates = async (force = false): Promise<UpdateInfo[]> => {
      if (!force && updates) return updates
      const result = (await rpc.updates({})) as { items: UpdateInfo[] }
      updates = result.items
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
      toast(T(verb, { name }), "info")
      try {
        const started = (await (method === "install" ? rpc.install({ name }) : rpc.update({ name }))) as {
          ok: boolean
          error: string | null
        }
        if (!started.ok) return toast(errorText(started.error ?? "") || T("failed"), "error")
        const job = await waitJob(name)
        if (!job.ok) return toast(errorText(job.error ?? "") || T("failed"), "error")
        entries = null
        updates = null
        const done =
          method === "install"
            ? job.restart
              ? "cli.tuiRestart"
              : "cli.installedOk"
            : job.restart
              ? "cli.updatedRestart"
              : "cli.updatedOk"
        toast(T(done, { name }), "success")
      } catch (error) {
        toast(errorText(error), "error")
      }
    }

    const entrySummary = (entry: Entry) => {
      const text = language() !== "en" ? entry.descriptionZh || entry.description : entry.description
      const tag = entry.tuiOnly ? ` · ${T("tuiOnly")}` : ""
      const name = entry.version ? `${entry.name}@${entry.version}` : entry.name
      const meta = [entry.owner, entry.stars ? `★ ${entry.stars}` : ""].filter(Boolean).join(" · ")
      return `${name}${meta ? ` · ${meta}` : ""}${tag} — ${clip(text, 90)}`
    }

    const pickEntry = async (list: Entry[], initial = ""): Promise<Entry | undefined> => {
      const pool = initial ? search(list, initial) : list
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
      const picked = await ui.dialog.select<string>({
        title: `${T("title")} (${pool.length})`,
        placeholder: T("cli.browseHint"),
        options,
        search: (needle, current) => {
          const query = needle.trim()
          if (!query) return current
          const rank = new Map(search(pool, query).map((entry, index): [string, number] => [entry.name, index]))
          return current
            .filter((option) => rank.has(option.value))
            .sort((left, right) => rank.get(left.value)! - rank.get(right.value)!)
        },
      })
      return picked ? byName.get(picked) : undefined
    }

    const entryAction = async (entry: Entry) => {
      const pendingUpdate = entry.installed
        ? (await loadUpdates().catch(() => [])).find((item) => item.name === entry.name && item.pending)
        : undefined
      const actions: Array<{ title: string; value: string; description?: string }> = []
      if (!entry.installed) actions.push({ title: T("install"), value: "install", description: `${entry.name}@${entry.version}` })
      if (entry.installed) actions.push({ title: T("uninstall"), value: "uninstall", description: entry.name })
      if (pendingUpdate?.latest) actions.push({ title: `${T("update")} → ${pendingUpdate.latest}`, value: "update" })
      actions.push({ title: T("cli.back"), value: "back" })
      const choice = await ui.dialog.select<string>({
        title: `${entry.title} (${entry.name}@${entry.version})`,
        placeholder: T("cli.action"),
        options: actions,
      })
      if (choice === "install") {
        const ok = await ui.dialog.confirm({
          title: T("confirmTitle"),
          message: `${entry.name}@${entry.version}\n\n${T("confirmBody")}`,
          label: { confirm: T("confirmOk"), cancel: T("cancel") },
        })
        if (ok) await runJob("install", entry.name, "cli.installing")
      } else if (choice === "uninstall") {
        const ok = await ui.dialog.confirm({
          title: T("cli.uninstallTitle", { name: entry.name }),
          message: T("cli.uninstallBody"),
          label: { confirm: T("uninstall"), cancel: T("cancel") },
        })
        if (!ok) return
        try {
          const result = (await rpc.uninstall({ name: entry.name })) as { ok: boolean; error: string | null }
          if (!result.ok) return toast(errorText(result.error ?? "") || T("failed"), "error")
          entries = null
          updates = null
          toast(T("cli.uninstalledOk", { name: entry.name }), "success")
        } catch (error) {
          toast(errorText(error), "error")
        }
      } else if (choice === "update" && pendingUpdate?.latest) {
        const ok = await ui.dialog.confirm({
          title: T("cli.updateTitle", { name: entry.name }),
          message: `${entry.version} → ${pendingUpdate.latest}`,
          label: { confirm: T("update"), cancel: T("cancel") },
        })
        if (ok) await runJob("update", entry.name, "cli.updating")
      }
    }

    const browse = async (initial = "") => {
      const list = await loadEntries()
      const entry = await pickEntry(list, initial)
      if (entry) await entryAction(entry)
    }

    const installedFlow = async () => {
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
      const current = await loadUpdates(true)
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
      const selected = await ui.dialog.select<string>({
        title: `${T("installedOnly")} (${rows.length})`,
        placeholder: T("searchHint"),
        options: rows.map((entry) => {
          const update = pending.get(entry.name)
          return {
            title: `${entry.title} v${latest.get(entry.name) ?? entry.version}${update?.latest ? ` → ${update.latest}` : ""}`,
            value: entry.name,
            description: entrySummary(entry),
          }
        }),
        search: (needle, options) => {
          const query = needle.trim().toLowerCase()
          if (!query) return options
          return options.filter(
            (option) => option.value.toLowerCase().includes(query) || option.title.toLowerCase().includes(query),
          )
        },
      })
      const entry = rows.find((row) => row.name === selected)
      if (entry) await entryAction(entry)
    }

    const searchNpmFlow = async () => {
      const query = await ui.dialog.prompt({ title: T("cli.searchNpm"), description: T("cli.npmPrompt"), placeholder: "memory" })
      if (query === undefined) return
      const result = (await rpc.npmSearch({ query, limit: 20, offset: 0 })) as unknown as { items: NpmHit[] }
      if (!result.items.length) return void (await ui.dialog.alert({ title: T("cli.searchNpm"), message: T("cli.npmEmpty") }))
      const options = result.items.map((hit) => ({
        title: `${hit.name}${hit.version ? `@${hit.version}` : ""}${hit.installed ? " ✓" : ""}${hit.tuiOnly ? ` · ${T("tuiOnly")}` : ""}`,
        value: hit.name,
        description: `${T("cli.npmSource")} ${clip(hit.description, 90)}`,
      }))
      const picked = await ui.dialog.select<string>({
        title: `${T("cli.searchNpm")} (${result.items.length})`,
        placeholder: T("cli.browseHint"),
        options,
      })
      const hit = result.items.find((item) => item.name === picked)
      if (!hit) return
      const ok = await ui.dialog.confirm({
        title: T("confirmTitle"),
        message: `${hit.name}${hit.version ? `@${hit.version}` : ""}\n\n${T("cli.npmSource")}\n\n${T("confirmBody")}`,
        label: { confirm: T("confirmOk"), cancel: T("cancel") },
      })
      if (ok) await runJob("install", hit.name, "cli.installing")
    }

    const installByNameFlow = async () => {
      const name = await ui.dialog.prompt({ title: T("cli.installByName"), description: T("cli.namePrompt"), placeholder: "opencode-foo" })
      const value = name?.trim()
      if (!value) return
      const ok = await ui.dialog.confirm({
        title: T("confirmTitle"),
        message: `${value}\n\n${T("cli.npmSource")}\n\n${T("confirmBody")}`,
        label: { confirm: T("confirmOk"), cancel: T("cancel") },
      })
      if (ok) await runJob("install", value, "cli.installing")
    }

    const open = async (input?: string) => {
      const initial = typeof input === "string" ? input.trim() : ""
      if (initial) {
        try {
          await browse(initial)
        } catch (error) {
          toast(errorText(error), "error")
        }
        return
      }
      for (;;) {
        const choice = await ui.dialog.select<string>({
          title: T("cli.title"),
          options: [
            { title: T("cli.browse"), value: "browse" },
            { title: T("installedOnly"), value: "installed" },
            { title: T("cli.searchNpm"), value: "npm" },
            { title: T("cli.installByName"), value: "name" },
            { title: T("refresh"), value: "refresh" },
          ],
        })
        if (!choice) return
        try {
          if (choice === "browse") await browse()
          else if (choice === "installed") await installedFlow()
          else if (choice === "npm") await searchNpmFlow()
          else if (choice === "name") await installByNameFlow()
          else if (choice === "refresh") {
            await loadEntries(true)
            await loadUpdates(true)
            toast(T("cli.refreshDone"), "success")
          }
        } catch (error) {
          toast(errorText(error), "error")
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
