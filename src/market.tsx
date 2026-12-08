import { For, Show, createSignal, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { Market } from "./rpc"
import { newer, samePackage } from "./logic"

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
  installed: boolean
}

type Category = { id: string; label: string; count: number }
type Counts = {
  health: { ok: number; warn: number; danger: number }
  opencode: { v2: number; v1: number; none: number }
  days: { d7: number; d30: number; d180: number }
  stars: { s10: number; s100: number; s1000: number }
}

type Updates = Array<{ name: string; current: string | null; latest: string | null; repo: string | null }>

const PAGE = 50

const compact = (value: number) =>
  value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}m` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)

export default function MarketPage(props: {
  toggle: { readonly value: { header: boolean } | undefined; set(next: { header: boolean }): void }
}) {
  const ctx = usePlugin()
  const [query, setQuery] = createSignal("")
  const [installedOnly, setInstalledOnly] = createSignal(false)
  const [category, setCategory] = createSignal<string | null>(null)
  const [health, setHealth] = createSignal<string | null>(null)
  const [opencode, setOpencode] = createSignal<string | null>(null)
  const [days, setDays] = createSignal<number | null>(null)
  const [minStars, setMinStars] = createSignal<number | null>(null)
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

  const updateFor = (name: string) => updates().find((item) => samePackage(item.name, name))
  // Only a version that is actually ahead counts; "5.3.3 → 5.3.3" and a local build ahead of npm are both noise.
  const pendingFor = (name: string) => {
    const item = updateFor(name)
    return item && item.current && item.latest && newer(item.latest, item.current) ? item : undefined
  }
  const pending = () =>
    updates().filter((item) => item.latest && item.current && newer(item.latest, item.current))
  // Installed view: whatever needs attention first, then the rest in catalog order.
  const visible = () =>
    installedOnly()
      ? [...rows()].sort((a, b) => Number(Boolean(pendingFor(b.name))) - Number(Boolean(pendingFor(a.name))))
      : rows()

  const filters = () => ({ category: category(), health: health(), opencode: opencode(), days: days(), minStars: minStars() })
  const active = () => Object.values(filters()).filter((value) => value !== null).length + (installedOnly() ? 1 : 0)

  const load = async (append = false) => {
    if (append) setMore(true)
    else setLoading(true)
    try {
      const offset = append ? rows().length : 0
      const next = await ctx.client.rpc(Market).market({ query: query(), installed: installedOnly(), ...filters(), offset, limit: PAGE })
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

  const updateOne = async (name: string) => {
    setUpdating(name)
    try {
      const result = await ctx.client.rpc(Market).update({ name })
      setError(result.ok ? null : (result.error ?? ctx.t("failed")))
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
    setOpencode(null)
    setDays(null)
    setMinStars(null)
    setInstalledOnly(false)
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
          <p style={{ margin: "0 0 10px" }}>{ctx.t("confirmBody")}</p>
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
      const result = install
        ? await ctx.client.rpc(Market).install({ name: entry.name })
        : await ctx.client.rpc(Market).uninstall({ name: entry.name })
      setError(result.ok ? null : (result.error ?? ctx.t("failed")))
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

  const Chip = (chip: { label: string; clear: () => void }) => (
    <ctx.ui.Button
      size="small"
      variant="ghost"
      onClick={() => {
        chip.clear()
        void load()
      }}
    >
      {chip.label} ✕
    </ctx.ui.Button>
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
        <Section title={ctx.t("category")}>
          <Option label={ctx.t("any")} value={null} current={category} set={setCategory} />
          <For each={categories()}>
            {(item) => <Option label={item.label} value={item.id} current={category} set={setCategory} count={item.count} />}
          </For>
        </Section>
        <Section title={ctx.t("health")}>
          <Option label={ctx.t("any")} value={null} current={health} set={setHealth} />
          <Option label={ctx.t("healthy")} value="ok" current={health} set={setHealth} count={counts()?.health.ok} />
          <Option label={ctx.t("warn")} value="warn" current={health} set={setHealth} count={counts()?.health.warn} />
          <Option label={ctx.t("danger")} value="danger" current={health} set={setHealth} count={counts()?.health.danger} />
        </Section>
        <Section title={ctx.t("version")}>
          <Option label={ctx.t("any")} value={null} current={opencode} set={setOpencode} />
          <Option label="V2" value="v2" current={opencode} set={setOpencode} count={counts()?.opencode.v2} />
          <Option label="V1" value="v1" current={opencode} set={setOpencode} count={counts()?.opencode.v1} />
          <Option label={ctx.t("unstated")} value="none" current={opencode} set={setOpencode} count={counts()?.opencode.none} />
        </Section>
        <Section title={ctx.t("recent")}>
          <Option label={ctx.t("any")} value={null} current={days} set={setDays} />
          <Option label={ctx.t("d7")} value={7} current={days} set={setDays} count={counts()?.days.d7} />
          <Option label={ctx.t("d30")} value={30} current={days} set={setDays} count={counts()?.days.d30} />
          <Option label={ctx.t("d180")} value={180} current={days} set={setDays} count={counts()?.days.d180} />
        </Section>
        <Section title={ctx.t("starsTitle")}>
          <Option label={ctx.t("any")} value={null} current={minStars} set={setMinStars} />
          <Option label="10+" value={10} current={minStars} set={setMinStars} count={counts()?.stars.s10} />
          <Option label="100+" value={100} current={minStars} set={setMinStars} count={counts()?.stars.s100} />
          <Option label="1000+" value={1000} current={minStars} set={setMinStars} count={counts()?.stars.s1000} />
        </Section>
      </ctx.ui.Dialog>
    ))

  return (
    <div style={{ "padding-top": "20px" }}>
      <div style={{ display: "flex", "align-items": "baseline", gap: "6px", "font-size": "12px", opacity: 0.5, "margin-bottom": "16px" }}>
        <span>{ctx.t("source")}</span>
        <a
          href="https://www.opendock.net/zh/plugins/"
          target="_blank"
          rel="noreferrer"
          style={{ color: "inherit", "text-decoration": "underline" }}
        >
          opendock.net
        </a>
        <span>· {ctx.t("catalog")} {at() ? new Date(at()).toLocaleString() : "-"}</span>
      </div>
      <div style={{ display: "flex", gap: "6px", "align-items": "center", "font-size": "12px", opacity: 0.6, "margin-bottom": "12px" }}>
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

      <div style={{ "max-width": "560px", "margin-bottom": "16px" }}>
        <ctx.ui.Switch
          label={ctx.t("showToggle")}
          description={ctx.t("showToggleDesc")}
          checked={props.toggle.value?.header ?? true}
          onChange={(next) => props.toggle.set({ header: next })}
        />
      </div>

      <div style={{ display: "flex", gap: "8px", "align-items": "flex-end", "margin-bottom": "6px" }}>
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
        <div style={{ display: "flex", gap: "4px" }}>
          <ctx.ui.Button
            size="small"
            variant={installedOnly() ? "neutral" : "contrast"}
            onClick={() => {
              setInstalledOnly(false)
              void load()
            }}
          >
            {ctx.t("discover")}
          </ctx.ui.Button>
          <ctx.ui.Button
            size="small"
            variant={installedOnly() ? "contrast" : "neutral"}
            onClick={() => {
              setInstalledOnly(true)
              void load()
            }}
          >
            {ctx.t("installedOnly")}
          </ctx.ui.Button>
        </div>
        <ctx.ui.Tooltip value={ctx.t("refresh")}>
          <ctx.ui.IconButton icon="outline-rotate-clockwise" label={ctx.t("refresh")} onClick={() => { void load(); void refreshUpdates() }} />
        </ctx.ui.Tooltip>
      </div>

      <div style={{ display: "flex", gap: "4px", "flex-wrap": "wrap", "align-items": "center", "font-size": "12px", opacity: 0.6, margin: "0 0 8px" }}>
        <span style={{ "margin-right": "6px" }}>
          {total()} {ctx.t("pluginsUnit")}
        </span>
        <Show when={category()}>
          {(id) => <Chip label={categories().find((item) => item.id === id())?.label ?? id()} clear={() => setCategory(null)} />}
        </Show>
        <Show when={health()}>{(value) => <Chip label={value()} clear={() => setHealth(null)} />}</Show>
        <Show when={opencode()}>{(value) => <Chip label={`V:${value()}`} clear={() => setOpencode(null)} />}</Show>
        <Show when={days()}>{(value) => <Chip label={`${value()}d`} clear={() => setDays(null)} />}</Show>
        <Show when={minStars()}>{(value) => <Chip label={`★${value()}+`} clear={() => setMinStars(null)} />}</Show>
      </div>

      <Show when={error()}>
        {(message) => <div style={{ color: "var(--color-danger, #d33)", "font-size": "13px", margin: "8px 0" }}>{message()}</div>}
      </Show>

      <Show when={pending().length > 0}>
        <div
          style={{
            display: "flex",
            "align-items": "center",
            gap: "8px",
            padding: "8px 10px",
            "margin-bottom": "8px",
            "border-radius": "6px",
            background: "color-mix(in srgb, #d9a13b 12%, transparent)",
          }}
        >
          <span style={{ width: "7px", height: "7px", "border-radius": "50%", background: "#d9a13b", "flex-shrink": 0 }} />
          <span style={{ "font-size": "13px", flex: 1 }}>
            {ctx.t("updatesN").replace("{n}", String(pending().length))}
            <span style={{ opacity: 0.6, "margin-left": "6px" }}>
              {pending()
                .map((item) => `${item.current} → ${item.latest}`)
                .join(", ")}
            </span>
          </span>
          <ctx.ui.Button size="small" variant="contrast" busy={updating() !== null} onClick={() => void updateAll()}>
            {ctx.t("updateAll")}
          </ctx.ui.Button>
        </div>
      </Show>

      <Show when={!loading()} fallback={<ctx.ui.Loader />}>
        <For each={visible()}>
          {(entry) => (
            <div
              style={{
                display: "flex",
                gap: "12px",
                padding: "10px 0",
                "border-bottom": "1px solid color-mix(in srgb, currentColor 10%, transparent)",
              }}
            >
              <div style={{ flex: 1, "min-width": 0 }}>
                <div style={{ display: "flex", "align-items": "baseline", gap: "8px", "flex-wrap": "wrap" }}>
                  <a
                    href={`https://www.opendock.net/zh/plugins/${entry.name}/`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(event) => {
                      event.preventDefault()
                      ctx.system.openExternal(`https://www.opendock.net/zh/plugins/${entry.name}/`)
                    }}
                    style={{ color: "inherit", "text-decoration": "none", "font-weight": 500, cursor: "pointer" }}
                    title={ctx.t("openPage")}
                  >
                    {entry.title}
                  </a>
                  <Show when={pendingFor(entry.name)}>
                    {(item) => (
                      <span style={{ "font-size": "11px", padding: "0 5px", "border-radius": "4px", background: "color-mix(in srgb, #d9a13b 18%, transparent)" }}>
                        {item().current} → {item().latest}
                      </span>
                    )}
                  </Show>
                  <Show when={pendingFor(entry.name)?.repo}>
                    {(repo) => (
                      <a
                        href={`${repo()}/releases`}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(event) => {
                          event.preventDefault()
                          ctx.system.openExternal(`${repo()}/releases`)
                        }}
                        style={{ "font-size": "11px", color: "inherit", opacity: 0.6 }}
                      >
                        {ctx.t("whatChanged")}
                      </a>
                    )}
                  </Show>
                  <Show when={entry.opencode && entry.opencode !== "v2" && entry.opencode !== "both"}>
                    <span style={{ "font-size": "11px", padding: "0 5px", "border-radius": "4px", background: "color-mix(in srgb, #d33 15%, transparent)" }}>
                      {entry.opencode}
                    </span>
                  </Show>
                  <Show when={entry.health === "danger"}>
                    <span style={{ "font-size": "11px", opacity: 0.7 }}>{ctx.t("risky")}</span>
                  </Show>
                </div>
                <div style={{ "font-size": "12px", opacity: 0.6, overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
                  {entry.description}
                </div>
                <div style={{ "font-size": "11px", opacity: 0.45, "margin-top": "2px" }}>
                  {entry.name} · ★{compact(entry.stars)} · {compact(entry.downloads)}/{ctx.t("month")} ·{" "}
                  {categories().find((item) => item.id === entry.category)?.label ?? entry.category}
                </div>
              </div>
              <div style={{ display: "flex", gap: "6px", "align-items": "center", "flex-shrink": 0 }}>
                <Show when={pendingFor(entry.name)}>
                  {(item) => (
                    <ctx.ui.Button
                      size="small"
                      variant="contrast"
                      busy={updating() === item().name}
                      onClick={() => void updateOne(item().name)}
                    >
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
              </div>
            </div>
          )}
        </For>
        <Show when={rows().length < total()}>
          <div style={{ display: "flex", "justify-content": "center", margin: "12px 0" }}>
            <ctx.ui.Button size="small" busy={more()} onClick={() => void load(true)}>
              {ctx.t("more")}
            </ctx.ui.Button>
          </div>
        </Show>
      </Show>
    </div>
  )
}
