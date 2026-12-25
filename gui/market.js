"use strict"

const ui = require("@opencode/ui")
const { rpc, compact, errorText, messageOf, highlightSegments } = require("./lib")

const PAGE = 12
const NPM_PAGE = 12
const CARD_SHOTS = 2
const CARD_SHOT_W = 132
const CARD_SHOT_H = 88
const CONFIRM_SHOT_W = 200
const CONFIRM_SHOT_H = 136
const JOB_WAIT_MS = 11 * 60 * 1000

/** The settings page: discover, install, update and remove catalog plugins. */
function registerMarket(ctx, shared) {
  const { changed, I18n, Server, Dialog, Store, System, Layout, header, listsStore } = shared
  const T = (key, args) => I18n.T(key, args)
  const editor = ctx.CreateEditor("")
  const Images = ctx.GetService("Images")
  const Windows = (() => {
    try {
      return ctx.GetService("Windows")
    } catch {
      return null
    }
  })()
  const PREVIEW_CONCURRENCY = 10
  const PREVIEW_TICK_MS = 120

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
    page: 1,
    at: 0,
    loading: true,
    busy: null,
    error: null,
    loadError: null,
    updates: [],
    updating: null,
    npm: { hits: [], total: 0, page: 1, loading: false, error: null, searched: false },
    started: false,
  }
  let loadSeq = 0

  // Preview images exist only for the current page; old handles are released when another page loads.
  let previewSeq = 0
  let previewIds = new Map()
  let previewShots = new Map()
  let previewFailed = new Set()
  let previewQueue = []
  let previewActive = []
  let previewTimer
  const imageStatus = (id) => {
    if (!id || !Images) return "failed"
    try {
      return Images.State(id).status
    } catch {
      return "failed"
    }
  }
  const slotStatus = (name, id, index) => {
    if (previewFailed.has(`${name}:${index}`)) return "failed"
    return id ? imageStatus(id) : "loading"
  }
  const clearPreviews = () => {
    previewSeq++
    if (previewTimer) {
      clearTimeout(previewTimer)
      previewTimer = undefined
    }
    previewQueue = []
    previewActive = []
    if (Images) {
      const unique = new Set()
      for (const ids of previewIds.values()) for (const id of ids) if (id) unique.add(id)
      for (const id of unique) {
        try {
          Images.Release(id)
        } catch {}
      }
    }
    previewIds = new Map()
    previewShots = new Map()
    previewFailed = new Set()
  }

  // Top-of-page cards are the ones the user sees first; lower cards wait for a free image slot.
  const visibleCardCount = (total) => {
    const cols = Layout && Layout.Narrow && Layout.Narrow() ? 1 : 2
    try {
      const height = Windows && Windows.ParentBounds ? Windows.ParentBounds()?.height : 0
      if (height > 0) return Math.min(total, 8, Math.max(1, Math.ceil((height - 150) / 280)) * cols)
    } catch {}
    return Math.min(total, 4)
  }

  const pumpPreviews = (seq) => {
    if (seq !== previewSeq || !Images) return
    let dirty = false
    previewActive = previewActive.filter((task) => {
      const status = imageStatus(task.id)
      if (status === "loading") return true
      if (status === "failed") previewFailed.add(`${task.name}:${task.index}`)
      dirty = true
      return false
    })
    while (previewActive.length < PREVIEW_CONCURRENCY && previewQueue.length) {
      const task = previewQueue.shift()
      let id = null
      try {
        id = Images.Load(task.src, { maxSize: 360 })
      } catch {}
      if (!id) {
        previewFailed.add(`${task.name}:${task.index}`)
        dirty = true
        continue
      }
      const ids = previewIds.get(task.name)
      if (ids) ids[task.index] = id
      const status = imageStatus(id)
      if (status === "loading") {
        previewActive.push({ ...task, id })
      } else {
        if (status === "failed") previewFailed.add(`${task.name}:${task.index}`)
        dirty = true
      }
    }
    if (dirty) changed.Fire()
    if (seq === previewSeq && (previewActive.length || previewQueue.length)) {
      if (previewTimer) clearTimeout(previewTimer)
      previewTimer = setTimeout(() => {
        previewTimer = undefined
        pumpPreviews(seq)
      }, PREVIEW_TICK_MS)
    }
  }

  const loadPreviews = async (rows) => {
    clearPreviews()
    const names = [...new Set(rows.map((entry) => entry.name))].slice(0, 20)
    if (!Images || !names.length) return
    const seq = previewSeq
    // Resolve every card's preview set before the list is shown, so cards keep one stable layout while images load.
    try {
      const result = await rpc(Server, "previews", { names })
      if (seq !== previewSeq) return
      const byName = new Map()
      for (const item of result.items || []) {
        const images = Array.isArray(item?.images)
          ? item.images.filter((src) => typeof src === "string" && /^https:\/\//i.test(src)).slice(0, 6)
          : []
        if (!images.length) continue
        previewShots.set(item.name, images)
        previewIds.set(item.name, Array.from({ length: Math.min(CARD_SHOTS, images.length) }, () => null))
        byName.set(item.name, images.slice(0, CARD_SHOTS))
      }
      const cards = names.flatMap((name) => (byName.has(name) ? [{ name, images: byName.get(name) }] : []))
      const visible = visibleCardCount(cards.length)
      const priority = cards.slice(0, visible)
      const rest = cards.slice(visible)
      // First screenshot of each visible card lands first; secondary tiles and below-fold cards follow.
      for (let index = 0; index < CARD_SHOTS; index++) {
        for (const card of priority) if (card.images[index]) previewQueue.push({ name: card.name, index, src: card.images[index] })
      }
      for (let index = 0; index < CARD_SHOTS; index++) {
        for (const card of rest) if (card.images[index]) previewQueue.push({ name: card.name, index, src: card.images[index] })
      }
      pumpPreviews(seq)
    } catch {}
  }
  const previewVersion = () => {
    if (!Images || !previewIds.size) return "previews:none"
    return [...previewIds.entries()]
      .flatMap(([name, ids]) => ids.map((id, index) => `${name}:${index}:${slotStatus(name, id, index)}`))
      .join("|")
  }
  const shotsOf = (name) => previewShots.get(name) || []
  const previewBlock = (entry) => {
    const ids = previewIds.get(entry.name) || []
    const tiles = ids.flatMap((id, index) => {
      const status = slotStatus(entry.name, id, index)
      if (status === "failed") return []
      if (status !== "loaded") {
        return [
          ui.box(
            {
              key: `preview-loading-${entry.name}-${index}`,
              w: CARD_SHOT_W,
              h: CARD_SHOT_H,
              shrink: false,
              align: "center",
              justify: "center",
              radius: 8,
              border: "border-weak",
              borderWidth: 1,
              fill: "surface-1",
            },
            [ui.loader({})],
          ),
        ]
      }
      return [
        ui.box(
          {
            key: `preview-open-${entry.name}-${index}`,
            w: CARD_SHOT_W,
            h: CARD_SHOT_H,
            shrink: false,
            cursor: "pointer",
            radius: 8,
            border: "border-weak",
            borderWidth: 1,
            fill: "surface-1",
            onPress: () => openGallery(entry, index),
          },
          [
            ui.image({
              key: `preview-${entry.name}-${index}`,
              image: id,
              w: CARD_SHOT_W,
              h: CARD_SHOT_H,
              fit: "contain",
              radius: 7,
            }),
          ],
        ),
      ]
    })
    if (!tiles.length) return null
    return ui.row(
      { key: `preview-strip-${entry.name}`, w: "full", gap: 6, align: "center", scrollX: true },
      tiles,
    )
  }

  // Fullscreen screenshot viewer for the current page's preview candidates (loaded lazily, one page at a time).
  const gallery = { name: "", title: "", shots: [], index: 0, images: new Map() }
  const releaseGalleryImages = () => {
    if (Images) {
      for (const id of new Set(gallery.images.values())) {
        try {
          Images.Release(id)
        } catch {}
      }
    }
    gallery.images = new Map()
  }
  const galleryImageId = (src, maxSize) => {
    if (!Images) return null
    const key = `${maxSize}:${src}`
    let id = gallery.images.get(key)
    if (!id) {
      try {
        id = Images.Load(src, { maxSize })
      } catch {}
      if (id) gallery.images.set(key, id)
    }
    return id || null
  }
  const openGallery = (entry, index = 0) => {
    const shots = shotsOf(entry.name)
    if (!shots.length) return
    releaseGalleryImages()
    gallery.name = entry.name
    gallery.title = entry.title || entry.name
    gallery.shots = shots
    gallery.index = Math.min(Math.max(0, index), shots.length - 1)
    Dialog.Open("screenshots")
  }
  const galleryGo = (next) => {
    const total = gallery.shots.length
    if (!total) return
    gallery.index = ((next % total) + total) % total
    changed.Fire()
  }

  // Thumbnail handles used by the install confirmation strip; released when that dialog closes or reopens.
  let confirmImages = new Map()
  const clearConfirmImages = () => {
    if (Images) {
      for (const id of new Set(confirmImages.values())) {
        try {
          Images.Release(id)
        } catch {}
      }
    }
    confirmImages = new Map()
  }
  const confirmImageId = (src) => {
    if (!Images) return null
    const key = `420:${src}`
    let id = confirmImages.get(key)
    if (!id) {
      try {
        id = Images.Load(src, { maxSize: 420 })
      } catch {}
      if (id) confirmImages.set(key, id)
    }
    return id || null
  }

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

  const load = async (targetPage = state.page, refresh = false) => {
    if (state.tab === "npm") return loadNpm()
    const mine = ++loadSeq
    const page = Math.max(1, Math.floor(targetPage) || 1)
    state.loading = true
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
        offset: (page - 1) * PAGE,
        limit: PAGE,
        refresh,
      })
      if (mine !== loadSeq) return
      const pages = Math.max(1, Math.ceil(next.total / PAGE))
      if (page > pages) {
        state.loading = false
        return await load(pages, refresh)
      }
      state.page = page
      state.rows = next.items
      state.categories = next.categories
      state.counts = next.counts
      state.total = next.total
      state.at = next.at
      state.loadError = null
      await loadPreviews(next.items)
      if (mine !== loadSeq) return
    } catch (error) {
      if (mine === loadSeq) showLoadError(error)
    } finally {
      if (mine === loadSeq) {
        state.loading = false
        changed.Fire()
      }
    }
  }

  const searchNow = () => (state.tab === "npm" ? loadNpm(1) : load(1))

  // The editor's own signals are what the host fires while typing / on Enter; filter as the text settles.
  let searchTimer
  editor.Changed.Connect(() => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void searchNow(), state.tab === "npm" ? 450 : 180)
  })
  editor.Submitted.Connect(() => {
    clearTimeout(searchTimer)
    void searchNow()
  })

  // The npm tab: OpenDock-unlisted packages, searched by full text and ranked by downloads plus GitHub stars.
  const loadNpm = async (targetPage = state.npm.page) => {
    const mine = ++loadSeq
    const page = Math.max(1, Math.floor(targetPage) || 1)
    state.npm.loading = true
    state.npm.error = null
    if (state.started) changed.Fire()
    try {
      const next = await rpc(Server, "npmSearch", { query: editor.Text().trim(), limit: NPM_PAGE, offset: (page - 1) * NPM_PAGE })
      if (mine !== loadSeq) return
      const total = Number.isFinite(next.total) ? next.total : next.items.length
      const pages = Math.max(1, Math.ceil(total / NPM_PAGE))
      if (page > pages) {
        state.npm.loading = false
        return await loadNpm(pages)
      }
      state.npm.page = page
      state.npm.hits = next.items
      state.npm.total = total
      state.npm.searched = true
      await loadPreviews(next.items)
      if (mine !== loadSeq) return
    } catch (error) {
      if (mine === loadSeq) state.npm.error = errorText(messageOf(error), T)
    } finally {
      if (mine === loadSeq) {
        state.npm.loading = false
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
      await new Promise((resolve) => setTimeout(() => resolve(undefined), 1500))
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
    if (entry.installed) {
      Dialog.Open("confirm-uninstall", entry)
    } else {
      clearConfirmImages()
      Dialog.Open("confirm-install", { ...entry, previews: shotsOf(entry.name) })
    }
  }

  const clearFilters = () => {
    state.category = null
    state.health = null
    state.opencode = "v2"
    state.days = null
    state.minStars = null
    state.sort = "score"
    state.dir = "desc"
    state.page = 1
    void load(1)
  }

  const switchTab = (next) => {
    if (next === state.tab) return
    state.tab = next
    state.page = 1
    state.npm.page = 1
    state.error = null
    state.loadError = null
    void load()
    if (next === "installed") void refreshUpdates()
  }

  const zh = () => I18n.Locale().id.startsWith("zh")
  const descOf = (entry) => (zh() ? entry.descriptionZh || entry.description : entry.description)
  const labelOf = (item) => (zh() ? item.labelZh || item.label : item.label)
  // OpenDock pages use a slug: unscoped names as-is, scoped as `owner--name` (not `/@owner/name`).
  const openPageUrl = (name) =>
    `${zh() ? "https://www.opendock.net/zh/plugins" : "https://www.opendock.net/plugins"}/${name.replace(/^@/, "").replace("/", "--")}`

  const pageList = (page, pages) => {
    if (pages <= 7) return Array.from({ length: pages }, (_, index) => index + 1)
    const wanted = new Set([1, pages, page - 1, page, page + 1])
    if (page <= 3) [2, 3, 4].forEach((n) => wanted.add(n))
    if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => wanted.add(n))
    const sorted = [...wanted].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b)
    const out = []
    sorted.forEach((n, index) => {
      if (index && n - sorted[index - 1] > 1) out.push("gap")
      out.push(n)
    })
    return out
  }

  const pager = (key, total, page, size, loading, go) => {
    const pages = Math.max(1, Math.ceil(total / size))
    if (total <= size || pages <= 1) return null
    const from = (page - 1) * size + 1
    const to = Math.min(page * size, total)
    return ui.row(
      { key: `pager-${key}`, w: "full", gap: 6, align: "center", justify: "center", wrap: true, mt: 6 },
      [
        ui.text(T("pageInfo", { from, to, total }), { key: `page-info-${key}`, size: 12, color: "text-weaker" }),
        ui.button({
          key: `page-prev-${key}`,
          text: `‹ ${T("prevPage")}`,
          size: "small",
          variant: "neutral",
          disabled: loading || page <= 1,
          onPress: () => go(page - 1),
        }),
        ...pageList(page, pages).map((entry, index) =>
          entry === "gap"
            ? ui.text("…", { key: `page-gap-${key}-${index}`, size: 12, color: "text-weaker" })
            : ui.button({
                key: `page-${key}-${entry}`,
                text: String(entry),
                size: "small",
                variant: entry === page ? "contrast" : "neutral",
                disabled: loading || entry === page,
                onPress: () => go(entry),
              }),
        ),
        ui.button({
          key: `page-next-${key}`,
          text: `${T("nextPage")} ›`,
          size: "small",
          variant: "neutral",
          disabled: loading || page >= pages,
          onPress: () => go(page + 1),
        }),
      ],
    )
  }

  // --- dialogs ---

  ctx.AddDialog({
    id: "confirm-install",
    render: (view, props) => {
      const entry = (props && props.data) || { name: "" }
      const locale = I18n.Locale().id
      const shots = ((entry.previews && entry.previews.length ? entry.previews : shotsOf(entry.name)) || []).slice(0, 6)
      const shotIds = shots.map((src) => confirmImageId(src))
      const shotState = shotIds.map((id) => imageStatus(id)).join(",")
      return view.Memo(
        "confirm-install",
        `${locale}:${entry.name}:${entry.unlisted ? "unlisted" : "catalog"}:${shots.join("|")}:${shotState}`,
        () =>
          ui.frame({ key: "confirm-install", w: 460, pad: 16, gap: 12 }, [
            ui.dialogHeader({ title: T("confirmTitle") }),
            ui.text(T("confirmBody"), { size: 13, lineHeight: 20, color: "text-base", wrap: true }),
            entry.unlisted ? ui.text(T("cli.npmSource"), { size: 12, color: "status-danger", wrap: true }) : null,
            shots.length
              ? ui.col({ key: "confirm-shots", w: "full", gap: 6 }, [
                  ui.text(`${T("screenshots")} (${shots.length})`, { size: 12, weight: "medium", color: "text-weak" }),
                  ui.row(
                    { key: "confirm-shot-row", w: "full", gap: 8, align: "center", scrollX: true },
                    shots.flatMap((src, index) => {
                      const id = shotIds[index]
                      const status = imageStatus(id)
                      if (status === "failed") return []
                      if (status !== "loaded") {
                        return [
                          ui.box(
                            {
                              key: `confirm-shot-loading-${index}`,
                              w: CONFIRM_SHOT_W,
                              h: CONFIRM_SHOT_H,
                              shrink: false,
                              align: "center",
                              justify: "center",
                              radius: 8,
                              border: "border-weak",
                              borderWidth: 1,
                              fill: "surface-1",
                            },
                            [ui.loader({})],
                          ),
                        ]
                      }
                      return [
                        ui.box(
                          {
                            key: `confirm-shot-box-${index}`,
                            w: CONFIRM_SHOT_W,
                            h: CONFIRM_SHOT_H,
                            shrink: false,
                            radius: 8,
                            border: "border-weak",
                            borderWidth: 1,
                            fill: "surface-1",
                          },
                          [
                            ui.image({
                              key: `confirm-shot-${index}`,
                              image: id,
                              w: CONFIRM_SHOT_W,
                              h: CONFIRM_SHOT_H,
                              fit: "contain",
                              radius: 7,
                              preview: true,
                              label: `${entry.title || entry.name} ${T("screenshots")} ${index + 1}`,
                            }),
                          ],
                        ),
                      ]
                    }),
                  ),
                ])
              : null,
            ui.col({ gap: 4 }, [
              ui.text(`opencode plugin add ${entry.name}`, { size: 12, color: "text-weak", mono: true, wrap: true }),
              ui.text(`${T("confirmSource")} registry.npmjs.org · ${T("confirmWrites")} opencode.jsonc / opencode.json / cli.json → plugins[]`, {
                size: 12,
                color: "text-weaker",
                wrap: true,
              }),
            ]),
            ui.row({ w: "full", gap: 8, justify: "end" }, [
              ui.button({
                text: T("cancel"),
                variant: "neutral",
                onPress: () => {
                  clearConfirmImages()
                  Dialog.Close()
                },
              }),
              ui.button({
                text: T("confirmOk"),
                variant: "contrast",
                onPress: () => {
                  clearConfirmImages()
                  Dialog.Close()
                  void run(entry, true)
                },
              }),
            ]),
          ]),
      )
    },
  })

  // App Store-style screenshot viewer: large contain-fit preview plus thumbnail strip, opened from a card preview.
  ctx.AddDialog({
    id: "screenshots",
    size: "fullscreen",
    render: (view) => {
      const locale = I18n.Locale().id
      const shots = gallery.shots
      if (!shots.length) {
        return ui.frame({ key: "screenshots-empty", w: "full", h: "full", pad: 16, gap: 12 }, [
          ui.dialogHeader({ title: T("screenshots") }),
          ui.text(T("previewLoadFailed"), { size: 13, color: "text-weak" }),
        ])
      }
      const index = Math.min(Math.max(0, gallery.index), shots.length - 1)
      const bigId = galleryImageId(shots[index], 1200)
      const thumbIds = shots.map((src) => galleryImageId(src, 240))
      const stateKey = [...gallery.images.entries()].map(([key, id]) => `${key}:${imageStatus(id)}`).join("|")
      return view.Memo("screenshots", `${locale}:${changed.Version()}:${gallery.name}:${index}:${shots.length}:${stateKey}`, () => {
        const bigStatus = imageStatus(bigId)
        const bigNode =
          bigStatus === "loaded" && bigId
            ? ui.image({
                key: "gallery-image",
                image: bigId,
                w: "full",
                h: "full",
                fit: "contain",
                radius: 8,
                preview: true,
                label: `${gallery.title} ${T("screenshots")} ${index + 1}`,
              })
            : bigStatus === "loading"
              ? ui.loader({})
              : ui.text(T("previewLoadFailed"), { key: "gallery-failed", size: 13, color: "text-weak" })
        return ui.frame({ key: "screenshots-dialog", w: "full", h: "full", pad: 16, gap: 12 }, [
          ui.dialogHeader({ title: `${gallery.title} · ${T("screenshots")} ${index + 1}/${shots.length}` }),
          ui.box(
            {
              key: "gallery-stage",
              w: "full",
              grow: 1,
              align: "center",
              justify: "center",
              radius: 8,
              border: "border-weak",
              borderWidth: 1,
              fill: "surface-1",
              pad: 8,
            },
            [bigNode],
          ),
          ui.row({ key: "gallery-nav", w: "full", gap: 8, align: "center", justify: "center" }, [
            ui.button({
              key: "gallery-prev",
              text: `‹ ${T("prevPage")}`,
              size: "small",
              variant: "neutral",
              disabled: shots.length <= 1,
              onPress: () => galleryGo(index - 1),
            }),
            ui.text(`${index + 1} / ${shots.length}`, { key: "gallery-count", size: 12, color: "text-weak" }),
            ui.button({
              key: "gallery-next",
              text: `${T("nextPage")} ›`,
              size: "small",
              variant: "neutral",
              disabled: shots.length <= 1,
              onPress: () => galleryGo(index + 1),
            }),
          ]),
          shots.length > 1
            ? ui.row(
                { key: "gallery-thumbs", w: "full", gap: 8, align: "center", scrollX: true },
                shots.flatMap((src, i) => {
                  const id = thumbIds[i]
                  if (imageStatus(id) !== "loaded") return []
                  return [
                    ui.box(
                      {
                        key: `gallery-thumb-${i}`,
                        cursor: "pointer",
                        radius: 5,
                        border: "border-weak",
                        borderWidth: i === index ? 2 : 1,
                        fill: "surface-1",
                        help: `${i + 1}`,
                        onPress: () => galleryGo(i),
                      },
                      [ui.image({ key: `gallery-thumb-image-${i}`, image: id, w: 96, h: 60, fit: "cover", radius: 4 })],
                    ),
                  ]
                }),
              )
            : null,
          ui.row({ key: "gallery-actions", w: "full", justify: "end" }, [
            ui.button({
              key: "gallery-close",
              text: T("done"),
              variant: "contrast",
              onPress: () => {
                releaseGalleryImages()
                Dialog.Close()
              },
            }),
          ]),
        ])
      })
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
              state.page = 1
              void load(1)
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
  const updatedText = (ms) => {
    if (!ms) return ""
    const days = Math.max(0, Math.floor((Date.now() - ms) / 86_400_000))
    const time = days === 0 ? I18n.RelativeDay(0) || I18n.RelativeTime(0, "day") : I18n.RelativeTime(-days, "day")
    return T("updated", { time })
  }
  const richText = (text, query, props) => {
    const segments = highlightSegments(text, query)
    if (!segments.some((segment) => segment.match)) return ui.text(text, props)
    return ui.rich(
      segments.map((segment) => (segment.match ? { text: segment.text, bold: true, color: "text-interactive" } : { text: segment.text })),
      props,
    )
  }

  const card = (entry, best = false) => {
    const update = pendingFor(entry.name)
    const query = editor.Text().trim()
    const tuiOnly = entry.tuiOnly
    const offCatalog = Boolean(entry.offCatalog)
    const updated = offCatalog ? "" : updatedText(entry.pushedAt)
    const meta = offCatalog
      ? `npmjs.org · ${T("offCatalogBadge")}`
      : [entry.owner, `↓${compact(entry.downloads)}`, `★${compact(entry.stars)}`, updated].filter(Boolean).join(" · ")
    return ui.col(
      { key: `card-${entry.name}`, w: "full", gap: 8, pad: 12, radius: 8, border: "border-weak", borderWidth: 1, fill: "surface-1" },
      [
        previewBlock(entry),
        ui.box(
          {
            key: "title",
            cursor: "pointer",
            help: offCatalog ? T("openNpm") : T("openPage"),
            w: "full",
            onPress: () =>
              System.OpenExternal(
                offCatalog ? `https://www.npmjs.com/package/${entry.name}` : openPageUrl(entry.name),
              ),
          },
          [
            ui.row({ gap: 6, align: "center", w: "full" }, [
              richText(offCatalog ? entry.name : entry.title, query, {
                size: 14,
                weight: "semibold",
                color: "text-strong",
                noWrap: true,
                truncate: true,
                shrink: true,
                minW: 0,
              }),
              best ? tag("tag-best", T("cli.bestMatch"), "accent") : null,
              entry.version ? ui.text(`v${entry.version}`, { size: 11, color: "text-weaker", noWrap: true }) : null,
              entry.installed ? ui.text(`✓ ${T("installedBadge")}`, { size: 11, color: "status-success", noWrap: true }) : null,
            ]),
          ],
        ),
        ui.text(meta, {
          size: 11,
          color: "text-weaker",
          noWrap: true,
          truncate: true,
          w: "full",
          help: entry.pushedAt ? I18n.Date(entry.pushedAt, "dateTime") : undefined,
        }),
        richText(offCatalog ? T("offCatalogDesc") : descOf(entry), query, {
          size: 12,
          lineHeight: 18,
          color: "text-weak",
          wrap: true,
          maxLines: 2,
          grow: 1,
          w: "full",
        }),
        offCatalog
          ? ui.row({ gap: 4, wrap: true, align: "center", w: "full" }, [tag("tag-off", T("offCatalogBadge"), "warning")])
          : ui.row({ gap: 4, wrap: true, align: "center", w: "full" }, [
              tag(`tag-cat`, labelOf(entry)),
              entry.health === "warn" ? tag("tag-warn", T("warn"), "warning") : null,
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
        previewBlock(hit),
        ui.box(
          {
            key: "title",
            cursor: "pointer",
            help: T("openNpm"),
            w: "full",
            onPress: () => System.OpenExternal(`https://www.npmjs.com/package/${hit.name}`),
          },
          [
            ui.row({ gap: 6, align: "center", w: "full" }, [
              ui.text(hit.name, {
                size: 14,
                weight: "semibold",
                color: "text-strong",
                noWrap: true,
                truncate: true,
                shrink: true,
                minW: 0,
              }),
              hit.version ? ui.text(`v${hit.version}`, { size: 11, color: "text-weaker", noWrap: true }) : null,
              hit.installed ? ui.text(`✓ ${T("installedBadge")}`, { size: 11, color: "status-success", noWrap: true }) : null,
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
    const bar = pager("npm", np.total, np.page, NPM_PAGE, np.loading, (next) => void loadNpm(next))
    if (bar) out.push(bar)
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
      content.push(ui.col({ key: "cards", w: "full", cols: narrow ? 1 : 2, gap: 10 }, rows.map((entry, index) => card(entry, state.page === 1 && index === 0 && Boolean(editor.Text().trim())))))
    }
    if (!state.loading) {
      const bar = pager("catalog", state.total, state.page, PAGE, state.loading, (next) => {
        state.page = next
        void load(next)
      })
      if (bar) content.push(bar)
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
          disabled: state.updating !== null,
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
              void loadNpm(state.npm.page)
            } else {
              void load(state.page, true)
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
          { id: "installed", label: T("installedOnly"), badge: state.updates.length ? String(state.updates.length) : undefined },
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
        state.tab !== "npm" && state.tab !== "installed"
          ? ui.button({
              key: "filters",
              text: activeCount() ? `${T("filters")} (${activeCount()})` : T("filters"),
              variant: activeCount() ? "contrast" : "neutral",
              onPress: () => Dialog.Open("filters"),
            })
          : null,
      ]),
      state.tab !== "npm" && state.tab !== "installed"
        ? narrow
          ? ui.row({ key: "chips", w: "full", gap: 6, align: "center" }, [
              ui.select({
                key: "cat-select",
                w: "full",
                value: state.category ?? "all",
                options: [
                  {
                    value: "all",
                    label: `${state.opencode === "v2" ? T("allCompatible") : T("allCategories")} (${compact(state.total)})`,
                  },
                  ...cats.map((item) => ({ value: item.id, label: labelOf(item) })),
                ],
                onChange: (event) => {
                  const value = String(event.value)
                  state.category = value === "all" ? null : value
                  state.page = 1
                  void load(1)
                },
              }),
            ])
          : ui.row({ key: "chips", w: "full", gap: 6, align: "center", scrollX: true, py: 2 }, [
              ui.button({
                key: "cat-all",
                shrink: false,
                text: `${state.opencode === "v2" ? T("allCompatible") : T("allCategories")} (${compact(state.total)})`,
                size: "small",
                variant: state.category === null ? "contrast" : "neutral",
                onPress: () => {
                  state.category = null
                  state.page = 1
                  void load(1)
                },
              }),
              ...cats.map((item) =>
                ui.button({
                  key: `cat-${item.id}`,
                  shrink: false,
                  text: labelOf(item),
                  size: "small",
                  variant: state.category === item.id ? "contrast" : "neutral",
                  onPress: () => {
                    state.category = state.category === item.id ? null : item.id
                    state.page = 1
                    void load(1)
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
      const version = `${changed.Version()}:${listsStore.Version()}:${header.Version()}:${editor.Version()}:${locale}:${narrow}:${previewVersion()}`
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
