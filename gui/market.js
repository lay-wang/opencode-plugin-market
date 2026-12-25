"use strict"

const ui = require("@opencode/ui")
const { rpc, compact, errorText, messageOf } = require("./lib")

const PAGE = 50
const JOB_WAIT_MS = 11 * 60 * 1000

/** The settings page: discover, install, update and remove catalog plugins. */
function registerMarket(ctx, shared) {
  const { changed, I18n, Server, Dialog, Store, System, Layout, header, listsStore } = shared
  const T = (key, args) => I18n.T(key, args)
  const editor = ctx.CreateEditor("")

  const state = {
    tab: "discover",
    category: null,
    health: null,
    opencode: "v2",
    days: null,
    minStars: null,
    sort: "score",
    dir: "desc",
    rows: [],
    categories: [],
    counts: null,
    total: 0,
    at: 0,
    loading: true,
    more: false,
    busy: null,
    error: null,
    loadError: null,
    updates: [],
    updating: null,
    npm: { hits: [], loading: false, error: null, searched: false, more: false, limit: 20, canMore: false },
    started: false,
  }
  let loadSeq = 0

  const lists = () => {
    const value = listsStore.Get()
    return {
      favorites: value && Array.isArray(value.favorites) ? value.favorites : [],
      hidden: value && Array.isArray(value.hidden) ? value.hidden : [],
    }
  }
  const isFavorite = (name) => lists().favorites.includes(name)
  const isHidden = (name) => lists().hidden.includes(name)

  const writeLists = (next) => {
    listsStore.Set(next)
    changed.Fire()
  }
  const toggleFavorite = (name) => {
    const current = lists()
    writeLists({
      ...current,
      favorites: isFavorite(name)
        ? current.favorites.filter((item) => item !== name)
        : [...current.favorites, name],
    })
    void load()
  }
  const toggleHidden = (name) => {
    const current = lists()
    writeLists({
      ...current,
      hidden: isHidden(name)
        ? current.hidden.filter((item) => item !== name)
        : [...current.hidden, name],
    })
    void load()
  }

  const updateFor = (name) => state.updates.find((item) => item.name === name)
  const pendingFor = (name) => {
    const item = updateFor(name)
    return item && item.pending ? item : undefined
  }
  const pending = () => state.updates.filter((item) => item.pending)

  const filters = () => ({
    category: state.category,
    health: state.health,
    opencode: state.opencode,
    days: state.days,
    minStars: state.minStars,
  })
  const activeCount = () => Object.values(filters()).filter((value) => value !== null).length

  const showError = (error) => {
    state.error = errorText(messageOf(error), T)
  }
  const showLoadError = (error) => {
    state.loadError = errorText(messageOf(error), T)
  }
  const setResult = (result) => {
    state.error = result.ok ? null : result.error ? errorText(result.error, T) : T("failed")
  }

  const load = async (append = false, refresh = false) => {
    if (state.tab === "npm") return loadNpm()
    const mine = ++loadSeq
    if (append) state.more = true
    else state.loading = true
    if (state.started) changed.Fire()
    try {
      const current = lists()
      const next = await rpc(Server, "market", {
        query: editor.Text(),
        installed: state.tab === "installed",
        ...filters(),
        sort: state.sort,
        dir: state.dir,
        hidden: state.tab === "hidden" ? [] : current.hidden,
        only: state.tab === "favorites" ? current.favorites : state.tab === "hidden" ? current.hidden : null,
        offset: append ? state.rows.length : 0,
        limit: PAGE,
        refresh,
      })
      if (mine !== loadSeq) return
      state.rows = append ? [...state.rows, ...next.items] : next.items
      state.categories = next.categories
      state.counts = next.counts
      state.total = next.total
      state.at = next.at
      state.loadError = null
    } catch (error) {
      if (mine === loadSeq) showLoadError(error)
    } finally {
      if (mine === loadSeq) {
        state.loading = false
        state.more = false
        changed.Fire()
      }
    }
  }

  // The editor's own signals are what the host fires while typing / on Enter; filter as the text settles.
  let searchTimer
  editor.Changed.Connect(() => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void load(), state.tab === "npm" ? 450 : 180)
  })
  editor.Submitted.Connect(() => {
    clearTimeout(searchTimer)
    void load()
  })

  // The npm tab: OpenDock-unlisted packages, searched by full text and ranked by downloads plus GitHub stars.
  const NPM_PAGE = 20
  const NPM_MAX = 60
  const loadNpm = async (append = false) => {
    const mine = ++loadSeq
    const requestLimit = append ? Math.min(state.npm.limit + NPM_PAGE, NPM_MAX) : NPM_PAGE
    if (append) {
      state.npm.more = true
    } else {
      state.npm.loading = true
      state.npm.error = null
    }
    if (state.started) changed.Fire()
    try {
      const next = await rpc(Server, "npmSearch", { query: editor.Text().trim(), limit: requestLimit })
      if (mine !== loadSeq) return
      state.npm.hits = next.items
      state.npm.searched = true
      state.npm.limit = requestLimit
      state.npm.canMore = next.items.length >= requestLimit && requestLimit < NPM_MAX
    } catch (error) {
      if (mine === loadSeq) {
        if (append) state.error = errorText(messageOf(error), T)
        else state.npm.error = errorText(messageOf(error), T)
      }
    } finally {
      if (mine === loadSeq) {
        state.npm.loading = false
        state.npm.more = false
        changed.Fire()
      }
    }
  }

  const refreshUpdates = async () => {
    try {
      const next = await rpc(Server, "updates", {})
      state.updates = next.items
      changed.Fire()
    } catch (error) {
      state.error = T("checkFailed") + errorText(messageOf(error), T)
      changed.Fire()
    }
  }

  // install and update run as server-side jobs because a cold npm download outlives one call; poll until it settles.
  const waitJob = async (name) => {
    const deadline = Date.now() + JOB_WAIT_MS
    for (;;) {
      const job = await rpc(Server, "job", { name })
      if (job.state === "done") return { ok: job.ok, error: job.error }
      if (job.state === "missing") return { ok: false, error: job.error || "err.noJob" }
      if (Date.now() >= deadline) return { ok: false, error: "err.jobTimeout" }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }

  const updateOne = async (name) => {
    state.error = null
    state.updating = name
    changed.Fire()
    try {
      const started = await rpc(Server, "update", { name })
      const result = started.ok ? await waitJob(name) : started
      setResult(result)
      await refreshUpdates()
      if (state.tab !== "npm") await load()
    } catch (error) {
      showError(error)
    } finally {
      state.updating = null
      changed.Fire()
    }
  }

  // One at a time: every update rewrites the same config file. A failure stops the run instead of piling on.
  const updateAll = async () => {
    for (const item of pending()) {
      state.error = null
      await updateOne(item.name)
      if (state.error) return
    }
  }

  const run = async (entry, install) => {
    state.error = null
    state.busy = entry.name
    changed.Fire()
    try {
      const started = install
        ? await rpc(Server, "install", { name: entry.name })
        : await rpc(Server, "uninstall", { name: entry.name })
      const result = install && started.ok ? await waitJob(entry.name) : started
      setResult(result)
      if (state.tab === "npm") {
        if (result.ok) {
          state.npm.hits = state.npm.hits.map((hit) => (hit.name === entry.name ? { ...hit, installed: install } : hit))
        }
        await refreshUpdates()
      } else {
        await load()
        await refreshUpdates()
      }
    } catch (error) {
      showError(error)
    } finally {
      state.busy = null
      changed.Fire()
    }
  }

  const pick = (entry) => {
    // Every config change asks first: uninstalling also deletes downloaded copies.
    Dialog.Open(entry.installed ? "confirm-uninstall" : "confirm-install", entry)
  }

  const clearFilters = () => {
    state.category = null
    state.health = null
    state.opencode = "v2"
    state.days = null
    state.minStars = null
    state.sort = "score"
    state.dir = "desc"
    void load()
  }

  const switchTab = (next) => {
    if (next === state.tab) return
    state.tab = next
    state.error = null
    state.loadError = null
    void load()
  }

  const zh = () => I18n.Locale().id.startsWith("zh")
  const descOf = (entry) => (zh() ? entry.descriptionZh || entry.description : entry.description)
  const labelOf = (item) => (zh() ? item.labelZh || item.label : item.label)

  // --- dialogs ---

  ctx.AddDialog({
    id: "confirm-install",
    render: (view, props) => {
      const entry = (props && props.data) || { name: "" }
      const locale = I18n.Locale().id
      return view.Memo(
        "confirm-install",
        `${locale}:${entry.name}:${entry.unlisted ? "unlisted" : "catalog"}`,
        () =>
          ui.frame({ key: "confirm-install", w: 460, pad: 16, gap: 12 }, [
            ui.dialogHeader({ title: T("confirmTitle") }),
            ui.text(T("confirmBody"), { size: 13, lineHeight: 20, color: "text-base", wrap: true }),
            entry.unlisted ? ui.text(T("cli.npmSource"), { size: 12, color: "status-danger", wrap: true }) : null,
            ui.col({ gap: 4 }, [
              ui.text(`opencode plugin add ${entry.name}`, { size: 12, color: "text-weak", mono: true, wrap: true }),
              ui.text(`${T("confirmSource")} registry.npmjs.org · ${T("confirmWrites")} opencode.jsonc / opencode.json / cli.json → plugins[]`, {
                size: 12,
                color: "text-weaker",
                wrap: true,
              }),
            ]),
            ui.row({ w: "full", gap: 8, justify: "end" }, [
              ui.button({ text: T("cancel"), variant: "neutral", onPress: () => Dialog.Close() }),
              ui.button({
                text: T("confirmOk"),
                variant: "contrast",
                onPress: () => {
                  Dialog.Close()
                  void run(entry, true)
                },
              }),
            ]),
          ]),
      )
    },
  })

  ctx.AddDialog({
    id: "confirm-uninstall",
    render: (view, props) => {
      const entry = (props && props.data) || { name: "" }
      const locale = I18n.Locale().id
      return view.Memo(
        "confirm-uninstall",
        `${locale}:${entry.name}`,
        () =>
          ui.frame({ key: "confirm-uninstall", w: 460, pad: 16, gap: 12 }, [
            ui.dialogHeader({ title: T("removeTitle") }),
            ui.text(entry.name, { size: 12, color: "text-weak", mono: true, wrap: true }),
            ui.text(T("removeBody"), { size: 13, lineHeight: 20, color: "text-base", wrap: true }),
            ui.row({ w: "full", gap: 8, justify: "end" }, [
              ui.button({ text: T("cancel"), variant: "neutral", onPress: () => Dialog.Close() }),
              ui.button({
                text: T("removeOk"),
                variant: "danger",
                onPress: () => {
                  Dialog.Close()
                  void run(entry, false)
                },
              }),
            ]),
          ]),
      )
    },
  })

  ctx.AddDialog({
    id: "filters",
    size: "large",
    render: (view) => {
      const locale = I18n.Locale().id
      return view.Memo("filters", `${changed.Version()}:${locale}`, () => {
        const counts = state.counts
        const section = (title, options) =>
          ui.col({ gap: 6, w: "full" }, [
            ui.text(title, { size: 12, weight: "medium", color: "text-weak" }),
            ui.row({ gap: 6, wrap: true }, options),
          ])
        const option = (key, label, value, current, set, count) =>
          ui.button({
            key,
            text: count !== undefined ? `${label} ${compact(count)}` : label,
            size: "small",
            variant: current === value ? "contrast" : "neutral",
            onPress: () => {
              set(value)
              void load()
            },
          })

        return ui.frame({ key: "filters-root", w: "full", h: "full", pad: 16, gap: 12 }, [
          ui.dialogHeader({ title: T("filters") }),
          ui.col({ w: "full", grow: 1, gap: 14, scrollY: true }, [
            section(T("sortField"), [
              option("sort-score", T("byScore"), "score", state.sort, (v) => (state.sort = v)),
              option("sort-downloads", T("byDownloads"), "downloads", state.sort, (v) => (state.sort = v)),
              option("sort-stars", T("byStars"), "stars", state.sort, (v) => (state.sort = v)),
              option("sort-recent", T("byRecent"), "recent", state.sort, (v) => (state.sort = v)),
            ]),
            section(T("sortDir"), [
              option("dir-desc", T("desc"), "desc", state.dir, (v) => (state.dir = v)),
              option("dir-asc", T("asc"), "asc", state.dir, (v) => (state.dir = v)),
            ]),
            section(T("recent"), [
              option("days-any", T("anyTime"), null, state.days, (v) => (state.days = v)),
              option("days-1", T("d1"), 1, state.days, (v) => (state.days = v), counts && counts.days.d1),
              option("days-7", T("d7"), 7, state.days, (v) => (state.days = v), counts && counts.days.d7),
              option("days-30", T("d30"), 30, state.days, (v) => (state.days = v), counts && counts.days.d30),
              option("days-90", T("d90"), 90, state.days, (v) => (state.days = v), counts && counts.days.d90),
              option("days-365", T("d365"), 365, state.days, (v) => (state.days = v), counts && counts.days.d365),
            ]),
            section(T("version"), [
              option("ver-any", T("compatAny"), null, state.opencode, (v) => (state.opencode = v)),
              option("ver-v2", T("compatCurrent"), "v2", state.opencode, (v) => (state.opencode = v), counts && counts.opencode.v2),
              option("ver-v1", "V1", "v1", state.opencode, (v) => (state.opencode = v), counts && counts.opencode.v1),
              option("ver-none", T("unstated"), "none", state.opencode, (v) => (state.opencode = v), counts && counts.opencode.none),
            ]),
            section(T("health"), [
              option("health-any", T("any"), null, state.health, (v) => (state.health = v)),
              option("health-ok", T("healthy"), "ok", state.health, (v) => (state.health = v), counts && counts.health.ok),
              option("health-warn", T("warn"), "warn", state.health, (v) => (state.health = v), counts && counts.health.warn),
              option("health-danger", T("danger"), "danger", state.health, (v) => (state.health = v), counts && counts.health.danger),
            ]),
            section(T("starsTitle"), [
              option("stars-any", T("any"), null, state.minStars, (v) => (state.minStars = v)),
              option("stars-10", "10+", 10, state.minStars, (v) => (state.minStars = v), counts && counts.stars.s10),
              option("stars-100", "100+", 100, state.minStars, (v) => (state.minStars = v), counts && counts.stars.s100),
              option("stars-1000", "1000+", 1000, state.minStars, (v) => (state.minStars = v), counts && counts.stars.s1000),
            ]),
          ]),
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.button({ text: T("clear"), variant: "neutral", onPress: clearFilters }),
            ui.spacer({ grow: 1 }),
            ui.button({ text: T("viewCount", { n: state.total }), variant: "contrast", onPress: () => Dialog.Close() }),
          ]),
        ])
      })
    },
  })

  // --- page ---

  const tag = (key, text, variant) => ui.badge({ key, text, variant: variant || "neutral" })

  const card = (entry) => {
    const update = pendingFor(entry.name)
    const tags = entry.keywords
      .split(" ")
      .filter((word) => word && word !== "opencode-plugin" && word !== "opencode")
      .slice(0, 3)
    const tuiOnly = entry.tuiOnly
    return ui.col(
      { key: `card-${entry.name}`, w: "full", gap: 8, pad: 12, radius: 8, border: "border-weak", borderWidth: 1, fill: "surface-1" },
      [
        ui.box(
          {
            key: "title",
            cursor: "pointer",
            help: T("openPage"),
            w: "full",
            onPress: () => System.OpenExternal(`https://www.opendock.net/zh/plugins/${entry.name}/`),
          },
          [
            ui.row({ gap: 6, align: "center", wrap: true }, [
              ui.text(entry.title, { size: 14, weight: "semibold", color: "text-strong" }),
              entry.version ? ui.text(`v${entry.version}`, { size: 11, color: "text-weaker" }) : null,
              entry.installed ? ui.text(`✓ ${T("installedBadge")}`, { size: 11, color: "status-success" }) : null,
            ]),
          ],
        ),
        ui.text(`${entry.owner} · ↓${compact(entry.downloads)} · ★${compact(entry.stars)}`, {
          size: 11,
          color: "text-weaker",
          noWrap: true, truncate: true,
          w: "full",
        }),
        ui.text(descOf(entry), { size: 12, lineHeight: 18, color: "text-weak", wrap: true, maxLines: 3, grow: 1, w: "full" }),
        ui.row({ gap: 4, wrap: true, align: "center", w: "full" }, [
          tag(`tag-cat`, labelOf(entry)),
          ...tags.map((word, index) => tag(`tag-${index}`, word)),
          entry.health === "danger" ? tag("tag-danger", T("danger"), "danger") : null,
          entry.opencode && entry.opencode !== "v2" && entry.opencode !== "both"
            ? tag("tag-v1", String(entry.opencode), "danger")
            : null,
          tuiOnly ? tag("tag-tui", T("tuiOnly"), "warning") : null,
        ]),
        ui.row({ gap: 6, align: "center", w: "full", mt: 2 }, [
          update
            ? ui.button({
                key: "update",
                text: T("update"),
                size: "small",
                variant: "contrast",
                loading: state.updating === entry.name,
                onPress: () => void updateOne(entry.name),
              })
            : null,
          ui.button({
            key: "install",
            text: entry.installed ? T("uninstall") : T("install"),
            size: "small",
            variant: entry.installed ? "neutral" : "contrast",
            loading: state.busy === entry.name,
            onPress: () => pick(entry),
          }),
          ui.spacer({ grow: 1 }),
          ui.button({
            key: "favorite",
            text: isFavorite(entry.name) ? "★" : "☆",
            size: "small",
            variant: "ghost",
            label: isFavorite(entry.name) ? T("unfavorite") : T("favorite"),
            help: isFavorite(entry.name) ? T("unfavorite") : T("favorite"),
            onPress: () => toggleFavorite(entry.name),
          }),
          ui.iconButton({
            key: "hide",
            icon: "outline-eye-slash",
            size: "small",
            variant: "ghost-muted",
            label: T("hide"),
            help: T("hide"),
            onPress: () => toggleHidden(entry.name),
          }),
        ]),
      ],
    )
  }

  const npmCard = (hit) => {
    const repoLabel = hit.repo ? hit.repo.replace(/^https:\/\/github\.com\//i, "") : "npmjs.org"
    return ui.col(
      { key: `npm-card-${hit.name}`, w: "full", gap: 8, pad: 12, radius: 8, border: "border-weak", borderWidth: 1, fill: "surface-1" },
      [
        ui.box(
          {
            key: "title",
            cursor: "pointer",
            help: T("openNpm"),
            w: "full",
            onPress: () => System.OpenExternal(`https://www.npmjs.com/package/${hit.name}`),
          },
          [
            ui.row({ gap: 6, align: "center", wrap: true }, [
              ui.text(hit.name, { size: 14, weight: "semibold", color: "text-strong", noWrap: true, truncate: true }),
              hit.version ? ui.text(`v${hit.version}`, { size: 11, color: "text-weaker" }) : null,
              hit.installed ? ui.text(`✓ ${T("installedBadge")}`, { size: 11, color: "status-success" }) : null,
            ]),
          ],
        ),
        ui.text(`${repoLabel} · ↓${compact(hit.downloads)} · ★${compact(hit.stars)}`, {
          size: 11,
          color: "text-weaker",
          noWrap: true,
          truncate: true,
          w: "full",
        }),
        ui.text(hit.description || T("cli.npmSource"), {
          size: 12,
          lineHeight: 18,
          color: "text-weak",
          wrap: true,
          maxLines: 3,
          grow: 1,
          w: "full",
        }),
        ui.row({ gap: 4, wrap: true, align: "center", w: "full" }, [
          tag("tag-npm", "npm"),
          tag("tag-unlisted", T("npmUnlistedBadge"), "warning"),
          hit.tuiOnly ? tag("tag-tui", T("tuiOnly"), "warning") : null,
        ]),
        ui.row({ gap: 6, align: "center", w: "full", mt: 2 }, [
          ui.button({
            key: "install",
            text: hit.installed ? T("uninstall") : T("install"),
            size: "small",
            variant: hit.installed ? "neutral" : "contrast",
            loading: state.busy === hit.name,
            onPress: () => pick({ ...hit, unlisted: true }),
          }),
        ]),
      ],
    )
  }

  const npmNotice = () =>
    ui.col(
      { key: "npm-notice", w: "full", gap: 4, pad: 12, radius: 8, border: "border-weak", borderWidth: 1, fill: "surface-1" },
      [
        ui.text(T("npmNoticeTitle"), { size: 13, weight: "semibold", color: "text-strong" }),
        ui.text(T("npmNoticeBody"), { size: 12, lineHeight: 18, color: "text-weak", wrap: true, w: "full" }),
      ],
    )

  const npmContent = (narrow) => {
    const np = state.npm
    if (np.loading) return [ui.box({ key: "npm-loading", w: "full", py: 24, align: "center", justify: "center" }, [ui.loader({})])]
    if (np.error) return [ui.text(np.error, { key: "npm-error", size: 13, color: "status-danger", wrap: true, w: "full" })]
    if (!np.searched) return []
    if (!np.hits.length) return [ui.text(T("cli.npmEmpty"), { key: "npm-empty", size: 13, color: "text-weak", pad: 16 })]
    const out = [ui.col({ key: "npm-cards", w: "full", cols: narrow ? 1 : 2, gap: 10 }, np.hits.map((hit) => npmCard(hit)))]
    if (np.canMore) {
      out.push(
        ui.row({ key: "npm-more-row", w: "full", justify: "center", mt: 6 }, [
          ui.button({
            key: "npm-more",
            text: T("more"),
            variant: "neutral",
            loading: np.more,
            onPress: () => void loadNpm(true),
          }),
        ]),
      )
    }
    return out
  }

  const renderPage = (view, narrow) => {
    const items = pending()
    const cats = state.categories
    const rows = state.rows

    const content = []
    if (state.loading) {
      content.push(ui.box({ key: "loading", w: "full", py: 24, align: "center", justify: "center" }, [ui.loader({})]))
    } else if (rows.length === 0) {
      content.push(ui.text(T("empty"), { key: "empty", size: 13, color: "text-weak", pad: 16 }))
    } else {
      content.push(ui.col({ key: "cards", w: "full", cols: narrow ? 1 : 2, gap: 10 }, rows.map((entry) => card(entry))))
    }
    if (!state.loading && rows.length < state.total) {
      content.push(
        ui.row({ key: "more-row", w: "full", justify: "center", mt: 6 }, [
          ui.button({
            key: "more",
            text: `${T("more")} (${state.total - rows.length})`,
            variant: "neutral",
            loading: state.more,
            onPress: () => void load(true),
          }),
        ]),
      )
    }

    return ui.col({ key: "market-page", w: "full", pad: 16, gap: 12 }, [
      ui.row({ key: "top", w: "full", gap: 8, align: "center", wrap: true }, [
        state.tab === "npm"
          ? ui.row({ gap: 6, align: "center", wrap: true, grow: 1 }, [
              ui.text(T("source"), { size: 12, color: "text-weaker" }),
              ui.box(
                { cursor: "pointer", role: "link", onPress: () => System.OpenExternal("https://www.npmjs.com/") },
                [ui.text("npmjs.com", { size: 12, color: "text-interactive" })],
              ),
            ])
          : ui.row({ gap: 6, align: "center", wrap: true, grow: 1 }, [
              ui.text(T("source"), { size: 12, color: "text-weaker" }),
              ui.box(
                { cursor: "pointer", role: "link", onPress: () => System.OpenExternal("https://www.opendock.net/zh/plugins/") },
                [ui.text("opendock.net", { size: 12, color: "text-interactive" })],
              ),
              ui.text(`${T("catalog")} ${state.at ? I18n.Date(state.at, "dateTime") : "-"}`, { size: 12, color: "text-weaker" }),
            ]),
        ui.row({ key: "toggle-setting", gap: 6, align: "center", help: T("showToggleDesc") }, [
          ui.text(T("showToggle"), { size: 12, color: "text-weak" }),
          ui.switch({
            key: "show-toggle",
            checked: header.Get(),
            label: T("showToggle"),
            onChange: (event) => {
              header.Set(!!event.checked)
              changed.Fire()
            },
          }),
        ]),
        ui.button({
          key: "update-all",
          text: items.length ? `${T("updateAll")} (${items.length})` : T("upToDate"),
          size: "small",
          variant: "neutral",
          loading: state.updating !== null,
          onPress: () => void updateAll(),
        }),
        ui.iconButton({
          key: "refresh",
          icon: "refresh",
          label: T("refresh"),
          help: T("refresh"),
          size: "small",
          variant: "neutral",
          onPress: () => {
            state.error = null
            if (state.tab === "npm") {
              void loadNpm()
            } else {
              void load(false, true)
              void refreshUpdates()
            }
          },
        }),
      ]),
      state.error || state.loadError ? ui.text(state.error || state.loadError, { key: "error", size: 13, color: "status-danger", wrap: true, w: "full" }) : null,
      ui.tabs({
        key: "tabs",
        w: "full",
        value: state.tab,
        variant: "underline",
        items: [
          { id: "discover", label: T("discover") },
          { id: "installed", label: T("installedOnly"), badge: items.length ? String(items.length) : undefined },
          { id: "favorites", label: T("favorites"), badge: lists().favorites.length ? String(lists().favorites.length) : undefined },
          { id: "hidden", label: T("hiddenTab"), badge: lists().hidden.length ? String(lists().hidden.length) : undefined },
          { id: "npm", label: T("npmTab") },
        ],
        onChange: (event) => switchTab(String(event.value)),
      }),
      ui.row({ key: "search-row", w: "full", gap: 8, align: "center" }, [
        ui.field({
          key: "search",
          editor,
          w: "full",
          grow: 1,
          placeholder: state.tab === "npm" ? T("npmSearchHint") : T("searchHint"),
          icon: "magnifying-glass",
          clearable: editor.Text().length > 0,
        }),
        state.tab !== "npm"
          ? ui.button({
              key: "filters",
              text: activeCount() ? `${T("filters")} (${activeCount()})` : T("filters"),
              variant: activeCount() ? "contrast" : "neutral",
              onPress: () => Dialog.Open("filters"),
            })
          : null,
      ]),
      state.tab !== "npm"
        ? ui.row({ key: "chips", w: "full", gap: 6, align: "center", wrap: true }, [
            ui.button({
              key: "cat-all",
              text: `${state.opencode === "v2" ? T("allCompatible") : T("allCategories")} (${compact(state.total)})`,
              size: "small",
              variant: state.category === null ? "contrast" : "neutral",
              onPress: () => {
                state.category = null
                void load()
              },
            }),
            ...cats.map((item) =>
              ui.button({
                key: `cat-${item.id}`,
                text: labelOf(item),
                size: "small",
                variant: state.category === item.id ? "contrast" : "neutral",
                onPress: () => {
                  state.category = state.category === item.id ? null : item.id
                  void load()
                },
              }),
            ),
          ])
        : null,
      state.tab === "npm" ? npmNotice() : null,
      ...(state.tab === "npm" ? npmContent(narrow) : content),
      ui.col({ key: "shortcut-area", w: "full", gap: 8, mt: 12 }, [
        ui.divider({ w: "full" }),
        ui.row({ gap: 6, align: "center", wrap: true }, [
          ui.text(T("shortcut"), { size: 12, color: "text-weaker" }),
          ui.keybind({ command: "plugin-market.open" }),
        ]),
      ]),
    ])
  }

  ctx.AddSettingsPage({
    id: "plugin-market",
    icon: "logo",
    about: true,
    get title() {
      return T("title")
    },
    get entries() {
      return [{ id: "plugin-market", title: T("title"), description: T("searchHint") }]
    },
    render: (view) => {
      const locale = I18n.Locale().id
      if (!state.started) {
        state.started = true
        setTimeout(() => {
          void load()
          void refreshUpdates()
        }, 0)
      }
      const narrow = Layout.Narrow()
      const version = `${changed.Version()}:${listsStore.Version()}:${header.Version()}:${editor.Version()}:${locale}:${narrow}`
      return view.Memo("plugin-market", version, () => renderPage(view, narrow))
    },
  })

  ctx.AddCommand({
    id: "open",
    get title() {
      return T("title")
    },
    get description() {
      return T("command")
    },
    keywords: "market plugin 市场 插件 安装 install",
    section: "navigation",
    bind: "mod+shift+m",
    run: () => Layout.OpenSettings("plugin-market"),
  })
}

module.exports = { registerMarket }
