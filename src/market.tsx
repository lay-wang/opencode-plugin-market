import { For, Show, createSignal, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { Market } from "./rpc"
import { errorText, newer, samePackage } from "./logic"
import type { SortDir, SortField } from "./logic"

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
  health: string
  pushedAt: number
  keywords: string
  installed: boolean
}

type Category = { id: string; label: string; labelZh: string; count: number }
type Counts = {
  health: { ok: number; warn: number; danger: number }
  opencode: { v2: number; v1: number; none: number }
  host: { tui: number }
  days: { d1: number; d7: number; d30: number; d90: number; d365: number }
  stars: { s10: number; s100: number; s1000: number }
}

type Updates = Array<{ name: string; current: string | null; latest: string | null; repo: string | null }>
type Lists = { favorites: string[]; hidden: string[] }
type Tab = "discover" | "installed" | "favorites" | "hidden"

const PAGE = 50

const compact = (value: number) =>
  value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}m` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)

export default function MarketPage(props: {
  toggle: { readonly value: { header: boolean } | undefined; set(next: { header: boolean }): void }
  lists: {
    readonly value: Lists | undefined
    set(next: Lists): void
  }
}) {
  const ctx = usePlugin()
  const zh = () => ctx.locale.locale().startsWith("zh")
  const descOf = (entry: Entry) => (zh() ? entry.descriptionZh || entry.description : entry.description)
  const labelOf = (item: { label: string; labelZh: string }) => (zh() ? item.labelZh : item.label)

  const [tab, setTab] = createSignal<Tab>("discover")
  const [query, setQuery] = createSignal("")
  const [category, setCategory] = createSignal<string | null>(null)
  const [health, setHealth] = createSignal<string | null>(null)
  // On by default: this page only exists in the desktop app, so a TUI-only plugin can do nothing here.
  const [opencode, setOpencode] = createSignal<string | null>("v2")
  const [days, setDays] = createSignal<number | null>(null)
  const [minStars, setMinStars] = createSignal<number | null>(null)
  const [sort, setSort] = createSignal<SortField>("score")
  const [dir, setDir] = createSignal<SortDir>("desc")
  const [rows, setRows] = createSignal<Entry[]>([])
  const [categories, setCategories] = createSignal<Category[]>([])
  const [counts, setCounts] = createSignal<Counts | null>(null)
  const [total, setTotal] = createSignal(0)
  const [at, setAt] = createSignal(0)
  const [loading, setLoading] = createSignal(true)
  const [more, setMore] = createSignal(false)
  const [busy, setBusy] = createSignal<string | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [updates, setUpdates] = createSignal<Updates>([])
  const [updating, setUpdating] = createSignal<string | null>(null)

  const lists = () => props.lists.value ?? { favorites: [], hidden: [] }
  const isFavorite = (name: string) => lists().favorites.some((item) => samePackage(item, name))

  const write = (next: Lists) => props.lists.set(next)
  const toggleFavorite = (name: string) => {
    const current = lists()
    write(
      isFavorite(name)
        ? { ...current, favorites: current.favorites.filter((item) => !samePackage(item, name)) }
        : { ...current, favorites: [...current.favorites, name] },
    )
    void load()
  }
  const toggleHidden = (name: string) => {
    const current = lists()
    const hidden = current.hidden.some((item) => samePackage(item, name))
    write(
      hidden
        ? { ...current, hidden: current.hidden.filter((item) => !samePackage(item, name)) }
        : { ...current, hidden: [...current.hidden, name] },
    )
    void load()
  }

  const updateFor = (name: string) => updates().find((item) => samePackage(item.name, name))
  // Only a version that is actually ahead counts; "5.3.3 → 5.3.3" and a local build ahead of npm are both noise.
  const pendingFor = (name: string) => {
    const item = updateFor(name)
    return item && item.current && item.latest && newer(item.latest, item.current) ? item : undefined
  }
  const pending = () => updates().filter((item) => item.latest && item.current && newer(item.latest, item.current))

  const filters = () => ({ category: category(), health: health(), opencode: opencode(), days: days(), minStars: minStars() })
  const active = () => Object.values(filters()).filter((value) => value !== null).length

  const load = async (append = false) => {
    if (append) setMore(true)
    else setLoading(true)
    try {
      const offset = append ? rows().length : 0
      const current = lists()
      const next = await ctx.client.rpc(Market).market({
        query: query(),
        installed: tab() === "installed",
        ...filters(),
        sort: sort(),
        dir: dir(),
        // The blocked tab is the one place hidden plugins are the point, so it lists them instead of filtering them out.
        hidden: tab() === "hidden" ? [] : current.hidden,
        only: tab() === "favorites" ? current.favorites : tab() === "hidden" ? current.hidden : null,
        offset,
        limit: PAGE,
      })
      if (ctx.signal.aborted) return
      setRows(append ? [...rows(), ...(next.items as Entry[])] : (next.items as Entry[]))
      setCategories(next.categories as Category[])
      setCounts(next.counts as Counts)
      setTotal(next.total)
      setAt(next.at)
      setError(null)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
      setMore(false)
    }
  }

  const refreshUpdates = async () => {
    try {
      const next = await ctx.client.rpc(Market).updates({})
      if (!ctx.signal.aborted) setUpdates(next.items as Updates)
    } catch (e) {
      // Silence here reads as "everything is up to date", which is a different fact.
      if (!ctx.signal.aborted) setError(`${ctx.t("checkFailed")}${e instanceof Error ? e.message : String(e)}`)
    }
  }

  onMount(() => {
    void load()
    void refreshUpdates()
  })

  // install and update run as server-side jobs because a cold npm download outlives one call; poll until it settles.
  const waitJob = async (name: string) => {
    for (;;) {
      const state = await ctx.client.rpc(Market).job({ name })
      if (state.state === "done") return { ok: state.ok, error: state.error }
      if (ctx.signal.aborted) return { ok: false, error: ctx.t("failed") }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }

  const updateOne = async (name: string) => {
    setUpdating(name)
    try {
      const started = await ctx.client.rpc(Market).update({ name })
      const result = started.ok ? await waitJob(name) : started
      setError(result.ok ? null : (result.error ? errorText(result.error, ctx.t) : ctx.t("failed")))
      await refreshUpdates()
      await load()
    } catch (e) {
      setError(String(e))
    } finally {
      setUpdating(null)
    }
  }

  // One at a time: every update rewrites the same config file. A failure stops the run instead of piling on.
  const updateAll = async () => {
    for (const item of pending()) {
      await updateOne(item.name)
      if (error()) return
    }
  }

  const clear = () => {
    setCategory(null)
    setHealth(null)
    setOpencode("v2")
    setDays(null)
    setMinStars(null)
    setSort("score")
    setDir("desc")
    void load()
  }

  const switchTab = (next: Tab) => {
    setTab(next)
    void load()
  }

  const pick = (entry: Entry) => {
    if (entry.installed) return void run(entry, false)
    // Installing runs someone else's npm code as this server, with the CLI that owns it. Say exactly what will run
    // and where it lands, every time: the same click on a different row installs a different package.
    ctx.dialogs.open((dialog) => (
      <ctx.ui.Dialog
        title={ctx.t("confirmTitle")}
        footer={
          <div style={{ display: "flex", gap: "8px" }}>
            <ctx.ui.Button onClick={dialog.close}>{ctx.t("cancel")}</ctx.ui.Button>
            <ctx.ui.Button
              variant="contrast"
              onClick={() => {
                dialog.close()
                void run(entry, true)
              }}
            >
              {ctx.t("confirmOk")}
            </ctx.ui.Button>
          </div>
        }
      >
        <div style={{ "line-height": 1.6 }}>
          <p style={{ "margin": "0 0 10px" }}>{ctx.t("confirmBody")}</p>
          <div style={{ display: "grid", gap: "4px", "font-size": "12px", opacity: 0.75 }}>
            <div>
              <code>opencode plugin add {entry.name}</code>
            </div>
            <div>
              {ctx.t("confirmSource")} registry.npmjs.org · {ctx.t("confirmWrites")} opencode.jsonc → plugins[]
            </div>
          </div>
        </div>
      </ctx.ui.Dialog>
    ))
  }

  const run = async (entry: Entry, install: boolean) => {
    setBusy(entry.name)
    try {
      const started = install
        ? await ctx.client.rpc(Market).install({ name: entry.name })
        : await ctx.client.rpc(Market).uninstall({ name: entry.name })
      const result = install && started.ok ? await waitJob(entry.name) : started
      setError(result.ok ? null : (result.error ? errorText(result.error, ctx.t) : ctx.t("failed")))
      await load()
      await refreshUpdates()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }

  const Option = (option: {
    label: string
    value: string | number | null
    current: () => string | number | null
    set: (value: any) => void
    count?: number
  }) => (
    <ctx.ui.Button
      size="small"
      variant={option.current() === option.value ? "contrast" : "neutral"}
      onClick={() => {
        option.set(option.value)
        void load()
      }}
    >
      {option.label}
      <Show when={option.count !== undefined}>
        <span style={{ opacity: 0.5, "margin-left": "6px" }}>{compact(option.count!)}</span>
      </Show>
    </ctx.ui.Button>
  )

  const Section = (section: { title: string; children: JSX.Element }) => (
    <div style={{ "margin-bottom": "14px" }}>
      <div style={{ "font-size": "12px", opacity: 0.5, "margin-bottom": "6px" }}>{section.title}</div>
      <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px" }}>{section.children}</div>
    </div>
  )

  const openFilters = () =>
    ctx.dialogs.open((dialog) => (
      <ctx.ui.Dialog
        title={ctx.t("filters")}
        size="large"
        footer={
          <div style={{ display: "flex", gap: "8px", width: "100%", "align-items": "center" }}>
            <ctx.ui.Button onClick={clear}>{ctx.t("clear")}</ctx.ui.Button>
            <div style={{ flex: 1 }} />
            <ctx.ui.Button variant="contrast" onClick={dialog.close}>
              {ctx.t("viewCount").replace("{n}", String(total()))}
            </ctx.ui.Button>
          </div>
        }
      >
        <Section title={ctx.t("sortField")}>
          <Option label={ctx.t("byScore")} value="score" current={sort} set={setSort} />
          <Option label={ctx.t("byDownloads")} value="downloads" current={sort} set={setSort} />
          <Option label={ctx.t("byStars")} value="stars" current={sort} set={setSort} />
          <Option label={ctx.t("byRecent")} value="recent" current={sort} set={setSort} />
        </Section>
        <Section title={ctx.t("sortDir")}>
          <Option label={ctx.t("desc")} value="desc" current={dir} set={setDir} />
          <Option label={ctx.t("asc")} value="asc" current={dir} set={setDir} />
        </Section>
        <Section title={ctx.t("recent")}>
          <Option label={ctx.t("anyTime")} value={null} current={days} set={setDays} />
          <Option label={ctx.t("d1")} value={1} current={days} set={setDays} count={counts()?.days.d1} />
          <Option label={ctx.t("d7")} value={7} current={days} set={setDays} count={counts()?.days.d7} />
          <Option label={ctx.t("d30")} value={30} current={days} set={setDays} count={counts()?.days.d30} />
          <Option label={ctx.t("d90")} value={90} current={days} set={setDays} count={counts()?.days.d90} />
          <Option label={ctx.t("d365")} value={365} current={days} set={setDays} count={counts()?.days.d365} />
        </Section>
        <Section title={ctx.t("version")}>
          <Option label={ctx.t("compatAny")} value={null} current={opencode} set={setOpencode} />
          <Option label={ctx.t("compatCurrent")} value="v2" current={opencode} set={setOpencode} count={counts()?.opencode.v2} />
          <Option label="V1" value="v1" current={opencode} set={setOpencode} count={counts()?.opencode.v1} />
          <Option label={ctx.t("unstated")} value="none" current={opencode} set={setOpencode} count={counts()?.opencode.none} />
        </Section>
        <Section title={ctx.t("health")}>
          <Option label={ctx.t("any")} value={null} current={health} set={setHealth} />
          <Option label={ctx.t("healthy")} value="ok" current={health} set={setHealth} count={counts()?.health.ok} />
          <Option label={ctx.t("warn")} value="warn" current={health} set={setHealth} count={counts()?.health.warn} />
          <Option label={ctx.t("danger")} value="danger" current={health} set={setHealth} count={counts()?.health.danger} />
        </Section>
        <Section title={ctx.t("starsTitle")}>
          <Option label={ctx.t("any")} value={null} current={minStars} set={setMinStars} />
          <Option label="10+" value={10} current={minStars} set={setMinStars} count={counts()?.stars.s10} />
          <Option label="100+" value={100} current={minStars} set={setMinStars} count={counts()?.stars.s100} />
          <Option label="1000+" value={1000} current={minStars} set={setMinStars} count={counts()?.stars.s1000} />
        </Section>
      </ctx.ui.Dialog>
    ))

  const Tab = (item: { id: Tab; label: string; count?: number }) => (
    <button
      onClick={() => switchTab(item.id)}
      style={{
        appearance: "none",
        border: "none",
        background: "none",
        padding: "6px 2px",
        cursor: "pointer",
        color: "inherit",
        "font-size": "13px",
        "font-weight": tab() === item.id ? 600 : 400,
        opacity: tab() === item.id ? 1 : 0.6,
        "border-bottom": `2px solid ${tab() === item.id ? "currentColor" : "transparent"}`,
      }}
    >
      {item.label}
      <Show when={item.count !== undefined && item.count > 0}>
        <span style={{ "margin-left": "4px", opacity: 0.55 }}>({item.count})</span>
      </Show>
    </button>
  )

  const Card = (entry: Entry) => {
    const item = () => pendingFor(entry.name)
    return (
      <div
        style={{
          display: "flex",
          "flex-direction": "column",
          gap: "8px",
          padding: "12px",
          "border-radius": "8px",
          border: "1px solid color-mix(in srgb, currentColor 12%, transparent)",
          background: "color-mix(in srgb, currentColor 3%, transparent)",
        }}
      >
        <div style={{ display: "flex", gap: "8px", "align-items": "flex-start" }}>
          <div style={{ flex: 1, "min-width": 0 }}>
            <div style={{ display: "flex", "align-items": "baseline", gap: "6px", "flex-wrap": "wrap" }}>
              <a
                href={`https://www.opendock.net/zh/plugins/${entry.name}/`}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  ctx.system.openExternal(`https://www.opendock.net/zh/plugins/${entry.name}/`)
                }}
                style={{ color: "inherit", "text-decoration": "none", "font-weight": 600, cursor: "pointer" }}
                title={ctx.t("openPage")}
              >
                {entry.title}
              </a>
              <Show when={entry.version}>
                <span style={{ "font-size": "11px", opacity: 0.45 }}>v{entry.version}</span>
              </Show>
              <Show when={entry.installed}>
                <span style={{ "font-size": "11px", color: "var(--color-success, #2f9e44)" }}>✓ {ctx.t("installedBadge")}</span>
              </Show>
            </div>
            <div style={{ "font-size": "11px", opacity: 0.5, display: "flex", gap: "6px", "align-items": "center", "margin-top": "2px" }}>
              <Show when={entry.avatar}>
                {(src) => <img src={src()} alt="" width="14" height="14" style={{ "border-radius": "50%" }} />}
              </Show>
              <span>{entry.owner}</span>
              <span>· ↓{compact(entry.downloads)}</span>
              <span>· ★{compact(entry.stars)}</span>
            </div>
          </div>
        </div>

        <div
          style={{
            "font-size": "12px",
            "line-height": 1.5,
            opacity: 0.7,
            display: "-webkit-box",
            "-webkit-line-clamp": 3,
            "-webkit-box-orient": "vertical",
            overflow: "hidden",
          }}
        >
          {descOf(entry)}
        </div>

        <div style={{ display: "flex", gap: "4px", "flex-wrap": "wrap", "font-size": "11px", opacity: 0.55 }}>
          <span style={{ padding: "1px 6px", "border-radius": "4px", border: "1px solid color-mix(in srgb, currentColor 15%, transparent)" }}>
            {labelOf(entry)}
          </span>
          <For each={entry.keywords.split(" ").filter((word) => word && word !== "opencode-plugin" && word !== "opencode").slice(0, 3)}>
            {(word) => (
              <span style={{ padding: "1px 6px", "border-radius": "4px", border: "1px solid color-mix(in srgb, currentColor 15%, transparent)" }}>{word}</span>
            )}
          </For>
          <Show when={entry.health === "danger"}>
            <span style={{ padding: "1px 6px", "border-radius": "4px", background: "color-mix(in srgb, #d33 15%, transparent)" }}>{ctx.t("danger")}</span>
          </Show>
          <Show when={entry.opencode && entry.opencode !== "v2" && entry.opencode !== "both"}>
            <span style={{ padding: "1px 6px", "border-radius": "4px", background: "color-mix(in srgb, #d33 15%, transparent)" }}>{entry.opencode}</span>
          </Show>
          <Show when={!entry.surfaces.some((surface) => surface === "server" || surface === "gui")}>
            <span style={{ padding: "1px 6px", "border-radius": "4px", background: "color-mix(in srgb, #d9a13b 18%, transparent)" }}>
              {ctx.t("tuiOnly")}
            </span>
          </Show>
        </div>

        <div style={{ display: "flex", gap: "6px", "align-items": "center", "margin-top": "auto" }}>
          <Show when={item()}>
            {(pending) => (
              <ctx.ui.Button size="small" variant="contrast" busy={updating() === pending().name} onClick={() => void updateOne(pending().name)}>
                {ctx.t("update")}
              </ctx.ui.Button>
            )}
          </Show>
          <ctx.ui.Button
            size="small"
            variant={entry.installed ? "neutral" : "contrast"}
            busy={busy() === entry.name}
            onClick={() => pick(entry)}
          >
            {entry.installed ? ctx.t("uninstall") : ctx.t("install")}
          </ctx.ui.Button>
          <div style={{ flex: 1 }} />
          <ctx.ui.Tooltip value={isFavorite(entry.name) ? ctx.t("unfavorite") : ctx.t("favorite")}>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => toggleFavorite(entry.name)}>
              {isFavorite(entry.name) ? "★" : "☆"}
            </ctx.ui.Button>
          </ctx.ui.Tooltip>
          <ctx.ui.Tooltip value={ctx.t("hide")}>
            <ctx.ui.IconButton icon="outline-eye-slash" size="small" label={ctx.t("hide")} variant="ghost-muted" onClick={() => toggleHidden(entry.name)} />
          </ctx.ui.Tooltip>
        </div>
      </div>
    )
  }

  return (
    <div style={{ "padding-top": "20px" }}>
      <div style={{ display: "flex", gap: "8px", "align-items": "center", "margin-bottom": "10px" }}>
        <div style={{ "font-size": "12px", opacity: 0.5, display: "flex", gap: "6px", "align-items": "baseline", "flex-wrap": "wrap" }}>
          <span>{ctx.t("source")}</span>
          <a
            href="https://www.opendock.net/zh/plugins/"
            target="_blank"
            rel="noreferrer"
            style={{ color: "inherit", "text-decoration": "underline" }}
          >
            opendock.net
          </a>
          <span>
            · {ctx.t("catalog")} {at() ? new Date(at()).toLocaleString(ctx.locale.locale()) : "-"}
          </span>
        </div>
        <div style={{ flex: 1 }} />
        <ctx.ui.Tooltip value={ctx.t("showToggleDesc")}>
          <ctx.ui.Switch
            label={ctx.t("showToggle")}
            checked={props.toggle.value?.header ?? true}
            onChange={(next) => props.toggle.set({ header: next })}
          />
        </ctx.ui.Tooltip>
        <ctx.ui.Button size="small" variant="neutral" busy={updating() !== null} onClick={() => void updateAll()}>
          {pending().length ? ctx.t("updateAll") : ctx.t("upToDate")}
          <Show when={pending().length}>
            <span style={{ "margin-left": "6px" }}>({pending().length})</span>
          </Show>
        </ctx.ui.Button>
        <ctx.ui.Tooltip value={ctx.t("refresh")}>
          <ctx.ui.IconButton
            icon="outline-rotate-clockwise"
            label={ctx.t("refresh")}
            onClick={() => {
              void load()
              void refreshUpdates()
            }}
          />
        </ctx.ui.Tooltip>
      </div>

      <Show when={error()}>
        {(text) => <div style={{ color: "var(--color-danger, #d33)", "font-size": "13px", margin: "0 0 10px" }}>{text()}</div>}
      </Show>

      <div style={{ display: "flex", gap: "16px", "border-bottom": "1px solid color-mix(in srgb, currentColor 12%, transparent)", "margin-bottom": "12px" }}>
        <Tab id="discover" label={ctx.t("discover")} />
        <Tab id="installed" label={ctx.t("installedOnly")} count={pending().length} />
        <Tab id="favorites" label={ctx.t("favorites")} count={lists().favorites.length} />
        <Tab id="hidden" label={ctx.t("hiddenTab")} count={lists().hidden.length} />
      </div>

      <div style={{ display: "flex", gap: "8px", "align-items": "flex-end", "margin-bottom": "8px" }}>
        <div style={{ flex: 1 }}>
          <ctx.ui.TextInput
            type="search"
            label={ctx.t("search")}
            placeholder={ctx.t("searchHint")}
            value={query()}
            onInput={(value) => setQuery(value)}
            onSubmit={() => void load()}
          />
        </div>
        <ctx.ui.Button variant={active() ? "contrast" : "neutral"} onClick={openFilters}>
          {active() ? `${ctx.t("filters")} (${active()})` : ctx.t("filters")}
        </ctx.ui.Button>
      </div>

      <div style={{ display: "flex", gap: "6px", "align-items": "center", "margin-bottom": "14px", "overflow-x": "auto", "overflow-y": "hidden", padding: "4px 2px" }}>
        <span style={{ "flex-shrink": 0, display: "inline-flex" }}>
          <ctx.ui.Button size="small" variant={category() === null ? "contrast" : "neutral"} onClick={() => { setCategory(null); void load() }}>
            {opencode() === "v2" ? ctx.t("allCompatible") : ctx.t("allCategories")} ({compact(total())})
          </ctx.ui.Button>
        </span>
        <For each={categories()}>
          {(item) => (
            <span style={{ "flex-shrink": 0, display: "inline-flex" }}>
              <ctx.ui.Button
                size="small"
                variant={category() === item.id ? "contrast" : "neutral"}
                onClick={() => {
                  setCategory(category() === item.id ? null : item.id)
                  void load()
                }}
              >
                {labelOf(item)}
              </ctx.ui.Button>
            </span>
          )}
        </For>
      </div>

      <Show when={!loading()} fallback={<ctx.ui.Loader />}>
        <Show when={rows().length} fallback={<div style={{ "font-size": "13px", opacity: 0.6, padding: "24px 0" }}>{ctx.t("empty")}</div>}>
          <div style={{ display: "grid", "grid-template-columns": "repeat(auto-fill, minmax(300px, 1fr))", gap: "12px" }}>
            <For each={rows()}>{(entry) => <Card {...entry} />}</For>
          </div>
        </Show>
        <Show when={rows().length < total()}>
          <div style={{ display: "flex", "justify-content": "center", "margin-top": "14px" }}>
            <ctx.ui.Button variant="neutral" busy={more()} onClick={() => void load(true)}>
              {ctx.t("more")} ({total() - rows().length})
            </ctx.ui.Button>
          </div>
        </Show>
      </Show>

      <div style={{ "margin-top": "24px", "padding-top": "14px", "border-top": "1px solid color-mix(in srgb, currentColor 10%, transparent)" }}>
        <div style={{ display: "flex", gap: "6px", "align-items": "center", "font-size": "12px", opacity: 0.6, "margin-bottom": "10px" }}>
          <span>{ctx.t("shortcut")}</span>
          <For each={ctx.keybinds.keybind("plugin-market.open")} fallback={<span>—</span>}>
            {(key) => (
              <kbd style={{ "font-family": "inherit", padding: "0 4px", "border-radius": "3px", border: "1px solid color-mix(in srgb, currentColor 25%, transparent)" }}>
                {key}
              </kbd>
            )}
          </For>
          <ctx.ui.Button size="small" variant="ghost" onClick={() => ctx.layout.settings("shortcuts")}>
            {ctx.t("changeShortcut")}
          </ctx.ui.Button>
        </div>
      </div>
    </div>
  )
}
