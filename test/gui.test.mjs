import { createRequire } from "node:module"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

// The GUI files are CommonJS; load them from a temp folder outside the package so Node does not read them as ESM.
const work = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-market-gui-"))
const root = path.join(work, "gui")
fs.cpSync(fileURLToPath(new URL("../gui", import.meta.url)), root, { recursive: true })
const require = createRequire(import.meta.url)
const Module = require("node:module")

// --- stub host modules ---
const ui = new Proxy(
  {
    hex: (c) => c,
  },
  {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (prop === "text") return (text, props = {}) => ({ type: "text", text, props, children: [] })
      if (prop === "rich") return (items, props = {}) => ({ type: "rich", items, props, children: [] })
      return (props = {}, children = []) => ({ type: String(prop), props, children })
    },
  },
)
const pluginStub = {
  defineWindow(setup) {
    return { half: "window", setup }
  },
}
const load = Module._load
Module._load = function (request, parent, isMain) {
  if (request === "@opencode/plugin") return pluginStub
  if (request === "@opencode/ui") return ui
  return load.call(this, request, parent, isMain)
}

const catalogs = {
  en: JSON.parse(fs.readFileSync(path.join(root, "locales/en.json"), "utf8")),
  zh: JSON.parse(fs.readFileSync(path.join(root, "locales/zh.json"), "utf8")),
}
let locale = "zh"
let rpcCalls = []
let openedDialogs = []
let lastExternal = ""
let settingsButton = false
let narrowMode = false

const signal = () => {
  const listeners = []
  let version = 0
  return {
    Connect: (fn) => (listeners.push(fn), { Connected: true, Disconnect() {} }),
    Once: (fn) => (listeners.push(fn), { Connected: true, Disconnect() {} }),
    Wait: () => Promise.resolve(),
    Fire: (...args) => {
      version++
      for (const fn of listeners) fn(...args)
    },
    Version: () => version,
  }
}

const entry = (name, extra = {}) => {
  const item = {
    name,
    title: name,
    version: "1.0.0",
    owner: "owner",
    avatar: null,
    description: "English description",
    descriptionZh: "中文描述",
    stars: 1200,
    downloads: 34000,
    score: 99,
    category: "tools",
    label: "Tools",
    labelZh: "工具",
    opencode: "v2",
    surfaces: ["server", "gui"],
    health: "ok",
    pushedAt: Date.now(),
    keywords: "opencode-plugin market tools",
    installed: false,
    ...extra,
  }
  if (extra.tuiOnly === undefined) item.tuiOnly = !(item.surfaces.includes("server") || item.surfaces.includes("gui"))
  return item
}

const rpcResults = {
  market: (input) => ({
    at: Date.now(),
    total: 2,
    items: [entry("opencode-alpha"), entry("opencode-beta", { installed: true, opencode: "v1", surfaces: ["tui"], health: "danger" })],
    categories: [{ id: "tools", label: "Tools", labelZh: "工具", count: 2 }],
    counts: {
      health: { ok: 1, warn: 0, danger: 1 },
      opencode: { v2: 1, v1: 1, none: 0 },
      host: { tui: 1 },
      days: { d1: 1, d7: 1, d30: 1, d90: 1, d365: 1 },
      stars: { s10: 1, s100: 1, s1000: 1 },
    },
    echo: input,
  }),
  updates: () => ({ items: [{ name: "opencode-beta", current: "1.0.0", latest: "1.1.0", repo: "https://github.com/x/y", pending: true }] }),
  toggles: () => ({
    plugins: [
      { id: "opencode-beta", spec: "opencode-beta", label: "Beta", version: "1.0.0", description: "desc", enabled: true, status: "active", error: null, toggleable: true },
      { id: "/local/thing", spec: "/local/thing", label: "Local", version: null, description: "", enabled: false, status: "off", error: null, toggleable: true },
    ],
    skills: [{ id: "demo-skill", name: "Demo skill", description: "does things", source: "file" }],
  }),
  install: () => ({ ok: true, error: null }),
  uninstall: () => ({ ok: true, error: null }),
  update: () => ({ ok: true, error: null }),
  job: () => ({ state: "done", ok: true, error: null }),
  setEnabled: () => ({ ok: true, error: null }),
  removeSpec: () => ({ ok: true, error: null }),
  npmSearch: (input) => ({
    items: [
      {
        name: "unlisted-tui",
        version: "2.0.0",
        description: "TUI helper",
        repo: null,
        tuiOnly: true,
        installed: false,
        downloads: 1200,
        stars: 34,
      },
      {
        name: "unlisted-server",
        version: "1.2.3",
        description: "Server helper",
        repo: "https://github.com/acme/unlisted-server",
        tuiOnly: false,
        installed: false,
        downloads: 5000,
        stars: 42,
      },
    ],
    total: 2,
  }),
  previews: (input) => ({
    items: input.names.map((name) => ({
      name,
      images:
        name === "opencode-alpha"
          ? [
              "https://raw.githubusercontent.com/acme/opencode-alpha/HEAD/demo.png",
              "https://raw.githubusercontent.com/acme/opencode-alpha/HEAD/settings.png",
            ]
          : name === "unlisted-server"
            ? ["https://raw.githubusercontent.com/acme/unlisted-server/HEAD/demo.png"]
            : [],
    })),
  }),
}

const makeEditor = () => {
  const item = {
    text: "",
    _changed: signal(),
    _submitted: signal(),
    Text() {
      return this.text
    },
    Version() {
      return this.text.length
    },
    SetText(v) {
      this.text = v
    },
    Changed: null,
    Submitted: null,
    on() {},
  }
  item.Changed = item._changed
  item.Submitted = item._submitted
  return item
}
const editor = makeEditor()

const makeStore = (initial) => ({
  value: initial,
  version: 0,
  changed: signal(),
  Get() {
    return this.value
  },
  Set(v) {
    this.value = v
    this.version++
    this.changed.Fire(v)
  },
  Version() {
    return this.version
  },
  Changed: null,
})
const initialStores = { header: true, lists: { favorites: [], hidden: [] } }

const failedImages = new Set()
const imageStates = new Map()
const images = {
  Load(src) {
    const id = `image-${src}`
    if (!imageStates.has(id)) {
      imageStates.set(id, failedImages.has(src) ? { status: "failed", error: "bad image" } : { status: "loaded", width: 640, height: 360 })
    }
    return id
  },
  State(id) {
    return imageStates.get(id) ?? { status: "failed", error: "missing" }
  },
  Release(id) {
    imageStates.delete(id)
  },
}

const services = {
  Images: images,
  I18n: {
    T(key, args) {
      let s = catalogs[locale][key]
      if (s === undefined) s = catalogs.en[key] ?? key
      if (args) for (const [k, v] of Object.entries(args)) s = s.replaceAll(`{{${k}}}`, String(v))
      return s
    },
    Locale: () => ({ id: locale, tag: locale === "zh" ? "zh-CN" : "en-US", name: locale, direction: "ltr" }),
    Date: (ms, style) => `DATE(${style})`,
    RelativeTime: (value, unit) => `${Math.abs(value)} ${unit}${Math.abs(value) === 1 ? "" : "s"} ${value < 0 ? "ago" : "from now"}`,
    RelativeDay: (days) => (days === 0 ? "today" : null),
    Changed: signal(),
  },
  Server: {
    async RpcAsync(rpcId, method, input) {
      rpcCalls.push({ rpcId, method, input })
      assert.equal(rpcId, "plugin-market")
      const fn = rpcResults[method]
      if (!fn) return { ok: false, status: 404, error: "no method " + method }
      return { ok: true, status: 200, json: { output: fn(input) } }
    },
  },
  Dialog: {
    Open(id, data) {
      openedDialogs.push({ id, data })
    },
    Close() {},
    IsOpen: () => false,
  },
  Store: {
    Value(name, def) {
      const s = makeStore(initialStores[name] ?? def)
      s.Changed = s.changed
      return s
    },
  },
  System: {
    OpenExternal(url) {
      lastExternal = url
    },
  },
  Layout: {
    Narrow: () => narrowMode,
    OpenSettings(id) {
      settingsButton = id
    },
  },
  Composer: {
    InsertText(t) {
      lastExternal = "insert:" + t
    },
    Focus() {},
  },
}

const contributions = { pages: [], commands: [], dialogs: [], slots: [] }
const ctx = {
  id: "plugin-market",
  half: "window",
  contract: "1.22",
  options: {},
  CreateSignal: () => signal(),
  CreateEditor: () => editor,
  GetService: (name) => services[name],
  AddSettingsPage: (spec) => contributions.pages.push(spec),
  AddCommand: (spec) => contributions.commands.push(spec),
  AddDialog: (spec) => contributions.dialogs.push(spec),
  AddSlot: (spec) => contributions.slots.push(spec),
  Disposing: signal(),
}

const init = require(path.join(root, "init.js"))
assert.equal(init.half, "window")
init.setup(ctx)
console.log("registered:", Object.fromEntries(Object.entries(contributions).map(([k, v]) => [k, v.map((x) => x.id)])))

const memoVersions = new Map()
const view = {
  Memo: (key, version, build) => {
    memoVersions.set(key, version)
    return build()
  },
  Handler: (fn) => fn,
}

const walk = (node, fn) => {
  if (!node || typeof node !== "object") return
  fn(node)
  const children = node.children
  if (Array.isArray(children)) for (const c of children) walk(c, fn)
  else if (children && Array.isArray(children.flat)) for (const c of children.flat(3)) walk(c, fn)
}
const find = (tree, predicate) => {
  let hit
  walk(tree, (n) => {
    if (!hit && predicate(n)) hit = n
  })
  return hit
}

// 1) Page renders, kicks the first load, shows loading then rows.
const page = contributions.pages[0]
const tree1 = page.render(view, {})
assert.equal(tree1.type, "col")
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").length, 1)
assert.equal(rpcCalls.filter((c) => c.method === "updates").length, 1)
const tree2 = page.render(view, {})
const allNodes = []
const collect = (n) => { if (Array.isArray(n)) { for (const c of n) collect(c); return } if (!n || typeof n !== "object") return; allNodes.push(n); if (n.children) collect(n.children) }
collect(tree2)
const cards = allNodes.filter((n) => String(n.props?.key || "").startsWith("card-") && n.props.key !== "card-title")
assert.equal(cards.length, 2, "cards=" + cards.map(c=>c.props?.key))
assert.ok(find(tree2, (n) => n.type === "button" && n.props?.key === "install"))
assert.ok(JSON.stringify(tree2).includes("工具"))
assert.ok(JSON.stringify(tree2).includes("中文描述"))
assert.equal(find(tree2, (n) => /^tag-\d+$/.test(String(n.props?.key || ""))), undefined, "raw keywords are not card badges")
assert.ok(JSON.stringify(tree2).includes(catalogs.zh.updated.replace("{{time}}", "today")), "card meta shows relative update time")
console.log("page render ok: 2 cards, localized category and description")

// 1b) Refresh passes refresh: true so the server bypasses its 12h catalog cache.
const refreshBtn = find(tree2, (n) => n.type === "iconButton" && n.props?.key === "refresh")
assert.ok(refreshBtn)
refreshBtn.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.refresh, true, "refresh bypasses the cache")
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.sort, "score", "filters stay on the page during refresh")

// 1c) A missing job is a failure, not a silent success, and the failure text survives the following reload.
rpcResults.job = () => ({ state: "missing", ok: false, error: "err.noJob" })
const alphaInstall = find(cards.find((c) => c.props.key === "card-opencode-alpha"), (n) => n.type === "button" && n.props?.key === "install")
alphaInstall.props.onPress()
const alphaConfirm = contributions.dialogs.find((d) => d.id === "confirm-install")
const alphaOk = find(alphaConfirm.render(view, { data: openedDialogs.at(-1).data }), (n) => n.type === "button" && n.props?.variant === "contrast")
alphaOk.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "job").at(-1).input.name, "opencode-alpha")
assert.ok(JSON.stringify(page.render(view, {})).includes(catalogs.zh["err.noJob"]), "install failure stays visible after a successful reload")
rpcResults.job = () => ({ state: "done", ok: true, error: null })

// 1d) An installed card asks before uninstalling, and a failed uninstall stays visible after the reload.
const betaCard = cards.find((c) => c.props.key === "card-opencode-beta")
const betaUninstall = find(betaCard, (n) => n.type === "button" && n.props?.key === "install")
assert.ok(betaUninstall)
const uninstallCallsBefore = rpcCalls.filter((c) => c.method === "uninstall").length
betaUninstall.props.onPress()
assert.equal(openedDialogs.at(-1).id, "confirm-uninstall", "market uninstall asks for confirmation")
assert.equal(rpcCalls.filter((c) => c.method === "uninstall").length, uninstallCallsBefore, "no uninstall before confirmation")
const uninstallConfirm = contributions.dialogs.find((d) => d.id === "confirm-uninstall")
const uninstallOk = find(uninstallConfirm.render(view, { data: openedDialogs.at(-1).data }), (n) => n.type === "button" && n.props?.variant === "danger")
assert.ok(uninstallOk)
rpcResults.uninstall = () => ({ ok: false, error: "err.notConfigured" })
uninstallOk.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.ok(rpcCalls.some((c) => c.method === "uninstall" && c.input.name === "opencode-beta"))
assert.ok(JSON.stringify(page.render(view, {})).includes(catalogs.zh["err.notConfigured"]), "uninstall failure stays visible after a successful reload")

// 2) Install click opens confirm dialog; confirming starts install + job.
const alphaCard = cards.find((c) => c.props.key === "card-opencode-alpha")
const installBtn = find(alphaCard, (n) => n.type === "button" && n.props?.key === "install")
assert.ok(installBtn)
installBtn.props.onPress()
assert.equal(openedDialogs.at(-1).id, "confirm-install")
const confirm = contributions.dialogs.find((d) => d.id === "confirm-install")
const confirmTree = confirm.render(view, { data: openedDialogs.at(-1).data })
const okBtn = find(confirmTree, (n) => n.type === "button" && n.props?.variant === "contrast")
assert.ok(okBtn)
okBtn.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.ok(rpcCalls.some((c) => c.method === "install" && c.input.name === "opencode-alpha"))
assert.ok(rpcCalls.some((c) => c.method === "job" && c.input.name === "opencode-alpha"))
console.log("install confirm + job flow ok")

// 3) Filters dialog renders and option click loads.
const filters = contributions.dialogs.find((d) => d.id === "filters")
const filtersTree = filters.render(view, {})
assert.ok(find(filtersTree, (n) => n.type === "button" && n.props?.key === "sort-downloads"))
const before = rpcCalls.length
find(filtersTree, (n) => n.type === "button" && n.props?.key === "sort-downloads").props.onPress()
await new Promise((r) => setTimeout(r, 20))
const lastMarket = rpcCalls.filter((c) => c.method === "market").at(-1)
assert.equal(lastMarket.input.sort, "downloads")
console.log("filters dialog ok")

// 3b) Search reacts to editor typing (debounced) and Enter, with the query passed to the server.
editor.SetText("插件市场")
editor.Changed.Fire("插件市场")
await new Promise((r) => setTimeout(r, 230))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.query, "插件市场", "typing triggers a search")
editor.SetText("tavily")
editor.Submitted.Fire("tavily")
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.query, "tavily", "Enter triggers a search")
editor.SetText("")
editor.Changed.Fire("")
await new Promise((r) => setTimeout(r, 230))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.query, "", "clearing the field reloads the full list")
// The page memo version must include the editor's version or Rune keeps drawing the old field content.
editor.SetText("版本")
const beforeVersion = memoVersions.get("plugin-market")
page.render(view, {})
assert.notEqual(memoVersions.get("plugin-market"), beforeVersion, "editor changes invalidate the page memo")
editor.SetText("")
editor.Changed.Fire("")
await new Promise((r) => setTimeout(r, 230))
editor.SetText("opencode")
editor.Submitted.Fire("opencode")
await new Promise((r) => setTimeout(r, 20))
const queryTree = page.render(view, {})
const bestBadge = find(queryTree, (n) => n.props?.key === "tag-best")
assert.ok(bestBadge && bestBadge.props.text === catalogs.zh["cli.bestMatch"], "first search result carries the best match badge")
const highlighted = find(queryTree, (n) => n.type === "rich" && Array.isArray(n.items) && n.items.some((item) => item.bold && /opencode/i.test(item.text)))
assert.ok(highlighted, "matched query text is highlighted in card title/description")
editor.SetText("")
editor.Submitted.Fire("")
await new Promise((r) => setTimeout(r, 20))
console.log("search input ok")

// 4) Toggle dialog renders and interactions work.
const toggle = contributions.dialogs.find((d) => d.id === "toggle")
const slide = contributions.slots[0]
const slotTree = slide.render(view, { sessionId: "s1" })
assert.ok(slotTree)
const headerBtn = find(slotTree, (n) => n.props?.key === "header-toggle")
headerBtn.props.onPress()
const toggleTree = toggle.render(view, {})
await new Promise((r) => setTimeout(r, 20))
const toggleTree2 = toggle.render(view, {})
assert.ok(find(toggleTree2, (n) => n.props?.key === "plugin-opencode-beta"))
// flip switch
const sw = find(toggleTree2, (n) => n.type === "switch" && n.props?.key === "switch-opencode-beta")
sw.props.onChange({ checked: false })
await new Promise((r) => setTimeout(r, 20))
assert.ok(rpcCalls.some((c) => c.method === "setEnabled" && c.input.id === "opencode-beta" && c.input.enabled === false))
// remove button -> inline confirm -> confirm uninstall
const trash = find(toggleTree2, (n) => n.type === "iconButton" && n.props?.key === "remove-opencode-beta")
trash.props.onPress()
const toggleConfirm = toggle.render(view, {})
assert.ok(JSON.stringify(toggleConfirm).includes("removeBody") === false)
const uninstallBtn = find(toggleConfirm, (n) => n.type === "button" && n.props?.variant === "danger")
assert.ok(uninstallBtn)
uninstallBtn.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.ok(rpcCalls.some((c) => c.method === "removeSpec" && c.input.id === "opencode-beta"))
// failing switch keeps its message after reload
rpcResults.setEnabled = () => ({ ok: false, error: "err.busy" })
sw.props.onChange({ checked: true })
await new Promise((r) => setTimeout(r, 20))
assert.ok(JSON.stringify(toggle.render(view, {})).includes(catalogs.zh["err.busy"]), "toggle failure stays visible after reload")
rpcResults.setEnabled = () => ({ ok: true, error: null })
// skill row description is one-line ellipsis, with noWrap so Rune does not reserve blank wrapped height
const skillNode = find(toggle.render(view, {}), (n) => n.props?.key === "skill-demo-skill")
assert.ok(skillNode)
assert.equal(skillNode.type, "col", "skill row is a flex column, not a plain block box")
const skillDesc = find(skillNode, (n) => n.type === "text" && n.props?.noWrap === true && n.props?.truncate === true)
assert.ok(skillDesc, "skill description uses noWrap with truncate")
console.log("toggle dialog ok")

// 4b) The npm tab lists plugins OpenDock has not listed, in the same page layout.
const npmCalls = () => rpcCalls.filter((c) => c.method === "npmSearch")
const pageBeforeNpm = page.render(view, {})
const tabsNode = find(pageBeforeNpm, (n) => n.type === "tabs" && n.props?.key === "tabs")
assert.ok(tabsNode)
assert.ok(tabsNode.props.items.some((item) => item.id === "npm" && item.label === catalogs.zh.npmTab), "npm is a tab, not a search-row button")
assert.equal(find(pageBeforeNpm, (n) => n.type === "button" && n.props?.key === "npm-open"), undefined, "no npm button beside the search field")
const npmCallsBefore = npmCalls().length
tabsNode.props.onChange({ value: "npm" })
const npmLoadingTree = page.render(view, {})
assert.ok(JSON.stringify(npmLoadingTree).includes(catalogs.zh.npmNoticeTitle), "npm tab shows the unlisted-source warning")
assert.ok(JSON.stringify(npmLoadingTree).includes(catalogs.zh.npmNoticeBody), "npm tab shows the review warning")
assert.ok(JSON.stringify(npmLoadingTree).includes("npmjs.com"), "npm tab names its data source")
assert.equal(find(npmLoadingTree, (n) => n.type === "button" && n.props?.key === "filters"), undefined, "catalog filters are hidden in the npm tab")
assert.equal(find(npmLoadingTree, (n) => n.props?.key === "chips"), undefined, "catalog categories are hidden in the npm tab")
await new Promise((r) => setTimeout(r, 20))
assert.equal(npmCalls().length, npmCallsBefore + 1, "entering the npm tab runs its first search")
assert.deepEqual(npmCalls().at(-1).input, { query: "", limit: 12, offset: 0 }, "initial npm search lists popular unlisted plugins")
const npmTree = page.render(view, {})
assert.ok(JSON.stringify(npmTree).includes("unlisted-tui"), "npm hit is listed")
assert.ok(JSON.stringify(npmTree).includes("unlisted-server"), "second npm hit is listed")
assert.ok(JSON.stringify(npmTree).includes("↓1.2k"), "npm card shows monthly downloads")
assert.ok(JSON.stringify(npmTree).includes("★34"), "npm card shows GitHub stars")
assert.ok(JSON.stringify(npmTree).includes("acme/unlisted-server"), "npm card shows the repository")
assert.ok(JSON.stringify(npmTree).includes(catalogs.zh.npmUnlistedBadge), "unlisted badge is shown")
const tuiNpmCard = find(npmTree, (n) => n.props?.key === "npm-card-unlisted-tui")
const serverNpmCard = find(npmTree, (n) => n.props?.key === "npm-card-unlisted-server")
assert.ok(tuiNpmCard && serverNpmCard, "both npm cards rendered")
assert.ok(JSON.stringify(tuiNpmCard).includes(catalogs.zh.tuiOnly), "TUI-only npm hit is tagged")
assert.ok(!JSON.stringify(serverNpmCard).includes(catalogs.zh.tuiOnly), "server-capable npm hit is not tagged TUI only")
const npmInstall = find(tuiNpmCard, (n) => n.type === "button" && n.props?.key === "install")
assert.ok(npmInstall, "npm hit has an install button")
npmInstall.props.onPress()
assert.equal(openedDialogs.at(-1).id, "confirm-install", "npm install asks for confirmation")
const npmConfirm = contributions.dialogs
  .find((d) => d.id === "confirm-install")
  .render(view, { data: openedDialogs.at(-1).data })
assert.ok(JSON.stringify(npmConfirm).includes(catalogs.zh["cli.npmSource"]), "confirmation repeats the unlisted warning")
assert.ok(JSON.stringify(npmConfirm).includes("cli.json"), "confirmation names cli.json as a possible target")
const npmOk = find(npmConfirm, (n) => n.type === "button" && n.props?.variant === "contrast")
assert.ok(npmOk)
const npmInstallsBefore = rpcCalls.filter((c) => c.method === "install").length
npmOk.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "install").length, npmInstallsBefore + 1, "confirming installs the npm hit")
assert.ok(rpcCalls.some((c) => c.method === "install" && c.input.name === "unlisted-tui"))
const npmTreeInstalled = page.render(view, {})
const installedNpmCard = find(npmTreeInstalled, (n) => n.props?.key === "npm-card-unlisted-tui")
assert.ok(JSON.stringify(installedNpmCard).includes(catalogs.zh.installedBadge), "hit shows installed after the job succeeds")
assert.equal(
  find(installedNpmCard, (n) => n.type === "button" && n.props?.key === "install").props.text,
  catalogs.zh.uninstall,
  "installed hit offers uninstall",
)
assert.equal(npmCalls().length, npmCallsBefore + 1, "installing in the npm tab does not re-run the npm search")
editor.SetText("memory")
editor.Submitted.Fire("memory")
await new Promise((r) => setTimeout(r, 20))
assert.equal(npmCalls().at(-1).input.query, "memory", "submitting the shared search field searches npm in the npm tab")
editor.SetText("quota")
editor.Changed.Fire("quota")
await new Promise((r) => setTimeout(r, 520))
assert.equal(npmCalls().at(-1).input.query, "quota", "typing in the npm tab searches after the debounce")
rpcResults.npmSearch = () => {
  throw new Error("err.npmSearchFailed HTTP 500")
}
editor.SetText("boom")
editor.Submitted.Fire("boom")
await new Promise((r) => setTimeout(r, 20))
assert.ok(JSON.stringify(page.render(view, {})).includes("npm 搜索失败： HTTP 500"), "npm search errors show in the npm tab")
const popularNpm = Array.from({ length: 25 }, (_, index) => ({
  name: `unlisted-${index}`,
  version: "1.0.0",
  description: "plugin",
  repo: null,
  tuiOnly: false,
  installed: false,
  downloads: 100 - index,
  stars: 1,
}))
rpcResults.npmSearch = (input) => ({
  items: popularNpm.slice(input.offset, input.offset + input.limit),
  total: popularNpm.length,
})
editor.SetText("popular")
editor.Submitted.Fire("popular")
await new Promise((r) => setTimeout(r, 20))
assert.deepEqual(npmCalls().at(-1).input, { query: "popular", limit: 12, offset: 0 }, "first npm page asks for 12")
const pagedTree = page.render(view, {})
assert.ok(find(pagedTree, (n) => n.props?.key === "pager-npm"), "npm results show a page bar")
assert.equal(find(pagedTree, (n) => n.props?.key === "npm-more"), undefined, "npm no longer shows load more")
const nextNpm = find(pagedTree, (n) => n.type === "button" && n.props?.key === "page-next-npm")
assert.ok(nextNpm, "npm page bar has a next button")
nextNpm.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.deepEqual(npmCalls().at(-1).input, { query: "popular", limit: 12, offset: 12 }, "next npm page requests offset 12")
const npmPageTwo = page.render(view, {})
assert.ok(JSON.stringify(npmPageTwo).includes("unlisted-12"), "npm page two shows the next slice")
assert.ok(!JSON.stringify(npmPageTwo).includes("unlisted-0"), "npm page two drops the first slice")
const prevNpm = find(npmPageTwo, (n) => n.type === "button" && n.props?.key === "page-prev-npm")
assert.ok(prevNpm, "npm page bar has a previous button")
prevNpm.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.deepEqual(npmCalls().at(-1).input, { query: "popular", limit: 12, offset: 0 }, "previous npm page returns to offset 0")
const npmPageOneAgain = page.render(view, {})
assert.ok(JSON.stringify(npmPageOneAgain).includes("unlisted-0"), "previous npm page restores the first slice")
editor.SetText("")
editor.Changed.Fire("")
const npmTabs = find(page.render(view, {}), (n) => n.type === "tabs" && n.props?.key === "tabs")
npmTabs.props.onChange({ value: "discover" })
await new Promise((r) => setTimeout(r, 20))
const discoverAgain = page.render(view, {})
assert.ok(find(discoverAgain, (n) => n.type === "button" && n.props?.key === "filters"), "catalog filters return in Discover")
assert.equal(find(discoverAgain, (n) => n.props?.key === "npm-notice"), undefined, "npm notice is only in the npm tab")
console.log("npm tab ok")

// 4c) Previews: all card candidates (up to 3) are visible together in a horizontal strip; absent images render nothing.
const alphaPreview = find(discoverAgain, (n) => n.type === "image" && n.props?.key === "preview-opencode-alpha-0")
const alphaPreviewSecond = find(discoverAgain, (n) => n.type === "image" && n.props?.key === "preview-opencode-alpha-1")
assert.ok(alphaPreview && alphaPreviewSecond, "both README previews render together on the card")
const alphaStrip = find(discoverAgain, (n) => n.props?.key === "preview-strip-opencode-alpha")
assert.ok(alphaStrip, "card preview uses a horizontal screenshot strip")
assert.equal(alphaStrip.props.scrollX, true, "the card strip scrolls horizontally like dsh-market")
assert.equal(find(discoverAgain, (n) => n.props?.key === "preview-opencode-beta-0"), undefined, "entry without a preview renders no image")
const alphaPreviewId = `image-https://raw.githubusercontent.com/acme/opencode-alpha/HEAD/demo.png`
assert.equal(images.State(alphaPreviewId).status, "loaded", "preview loaded through the host Images service")
imageStates.set(alphaPreviewId, { status: "failed", error: "404" })
assert.equal(
  find(page.render(view, {}), (n) => n.props?.key === "preview-opencode-alpha-0"),
  undefined,
  "a failed preview disappears instead of leaving a blank image box",
)
assert.ok(
  find(page.render(view, {}), (n) => n.props?.key === "preview-opencode-alpha-1"),
  "the other preview remains visible when one fails",
)
imageStates.set(alphaPreviewId, { status: "loading" })
const loadingPreviewTree = page.render(view, {})
assert.equal(
  find(loadingPreviewTree, (n) => n.props?.key === "preview-opencode-alpha-0"),
  undefined,
  "a still-loading preview does not render an image before it loads",
)
assert.ok(
  find(loadingPreviewTree, (n) => n.props?.key === "preview-loading-opencode-alpha-0"),
  "a still-loading preview reserves its slot with a placeholder so cards do not jump",
)
imageStates.set(alphaPreviewId, { status: "loaded", width: 640, height: 360 })

// 4c-1) The list waits for preview metadata before showing cards, so rows and buttons keep their positions.
const basePreviews = rpcResults.previews
let releasePreviews
rpcResults.previews = (input) => new Promise((resolve) => { releasePreviews = () => resolve(basePreviews(input)) })
const refreshForPreviews = find(page.render(view, {}), (n) => n.type === "iconButton" && n.props?.key === "refresh")
refreshForPreviews.props.onPress()
await new Promise((r) => setTimeout(r, 0))
const waitingTree = page.render(view, {})
assert.equal(
  find(waitingTree, (n) => String(n.props?.key || "").startsWith("card-")),
  undefined,
  "cards wait for preview URLs instead of rendering first and shifting later",
)
assert.ok(find(waitingTree, (n) => n.props?.key === "loading"), "a loading indicator is shown while previews resolve")
releasePreviews()
await new Promise((r) => setTimeout(r, 20))
rpcResults.previews = basePreviews
const afterPreviews = page.render(view, {})
assert.ok(find(afterPreviews, (n) => n.props?.key === "preview-strip-opencode-alpha"), "cards and their preview slots render together")

// 4c-1b) Long card titles shrink and truncate inside the title row instead of pushing version/status past the card edge.
const alphaCardForLayout = find(afterPreviews, (n) => n.props?.key === "card-opencode-alpha")
const alphaTitle = find(alphaCardForLayout, (n) => n.type === "text" && n.text === "opencode-alpha")
assert.ok(alphaTitle, "card title text exists")
assert.equal(alphaTitle.props.noWrap, true, "card title stays on one line")
assert.equal(alphaTitle.props.truncate, true, "long card titles end with an ellipsis")
assert.equal(alphaTitle.props.shrink, true, "card title may shrink below its content width")
assert.equal(alphaTitle.props.minW, 0, "card title can shrink all the way to fit beside its badges")

// 4c-2) Multi-screenshot gallery: clicking a card tile opens the App Store-style viewer at that image.
const previewOpen = find(discoverAgain, (n) => n.props?.key === "preview-open-opencode-alpha-0")
assert.ok(previewOpen, "card preview is clickable as a gallery entry point")
previewOpen.props.onPress()
assert.equal(openedDialogs.at(-1).id, "screenshots", "clicking the preview opens the screenshot gallery")
const screenshotsDialog = contributions.dialogs.find((d) => d.id === "screenshots")
assert.ok(screenshotsDialog, "screenshot gallery dialog is registered")
let galleryTree = screenshotsDialog.render(view, {})
assert.ok(find(galleryTree, (n) => n.type === "image" && n.props?.key === "gallery-image"), "gallery shows the active screenshot large")
assert.ok(find(galleryTree, (n) => n.props?.key === "gallery-thumb-0"), "gallery shows thumbnail 1")
assert.ok(find(galleryTree, (n) => n.props?.key === "gallery-thumb-1"), "gallery shows thumbnail 2")
assert.ok(JSON.stringify(galleryTree).includes("1 / 2"), "gallery shows its position")
const galleryNext = find(galleryTree, (n) => n.type === "button" && n.props?.key === "gallery-next")
assert.ok(galleryNext, "gallery has a next button")
galleryNext.props.onPress()
galleryTree = screenshotsDialog.render(view, {})
assert.ok(JSON.stringify(galleryTree).includes("2 / 2"), "gallery advances to the second screenshot")
const galleryClose = find(galleryTree, (n) => n.type === "button" && n.props?.key === "gallery-close")
assert.ok(galleryClose)
galleryClose.props.onPress()

// 4c-3) The install confirmation shows the screenshot strip; each shot opens the native image viewer.
const alphaInstallAgain = find(discoverAgain, (n) => n.props?.key === "card-opencode-alpha")
const alphaInstallButton = find(alphaInstallAgain, (n) => n.type === "button" && n.props?.key === "install")
alphaInstallButton.props.onPress()
assert.equal(openedDialogs.at(-1).id, "confirm-install")
const confirmStrip = contributions.dialogs.find((d) => d.id === "confirm-install").render(view, { data: openedDialogs.at(-1).data })
const shot0 = find(confirmStrip, (n) => n.type === "image" && n.props?.key === "confirm-shot-0")
const shot1 = find(confirmStrip, (n) => n.type === "image" && n.props?.key === "confirm-shot-1")
assert.ok(shot0 && shot1, "install confirmation shows both screenshot thumbnails")
assert.equal(shot0.props.preview, true, "confirmation screenshots open the native full-size viewer")
assert.equal(shot1.props.image, "image-https://raw.githubusercontent.com/acme/opencode-alpha/HEAD/settings.png", "second confirmation screenshot uses the second candidate")

// 4d) Catalog lists also use numbered pages, with query changes returning to page one.
const many = Array.from({ length: 25 }, (_, index) => entry(`opencode-page-${index}`))
const counts = {
  health: { ok: 25, warn: 0, danger: 0 },
  opencode: { v2: 25, v1: 0, none: 0 },
  host: { tui: 0 },
  days: { d1: 25, d7: 25, d30: 25, d90: 25, d365: 25 },
  stars: { s10: 25, s100: 25, s1000: 25 },
}
rpcResults.market = (input) => ({
  at: Date.now(),
  total: many.length,
  items: many.slice(input.offset, input.offset + input.limit),
  categories: [{ id: "tools", label: "Tools", labelZh: "工具", count: 25 }],
  counts,
})
const refreshCatalog = find(page.render(view, {}), (n) => n.type === "iconButton" && n.props?.key === "refresh")
assert.ok(refreshCatalog)
refreshCatalog.props.onPress()
await new Promise((r) => setTimeout(r, 20))
const catalogPageOne = page.render(view, {})
assert.ok(find(catalogPageOne, (n) => n.props?.key === "pager-catalog"), "catalog shows a page bar")
assert.ok(JSON.stringify(catalogPageOne).includes("opencode-page-0"), "catalog page one shows its slice")
assert.ok(!JSON.stringify(catalogPageOne).includes("opencode-page-12"), "catalog page one hides later rows")
const catalogNext = find(catalogPageOne, (n) => n.type === "button" && n.props?.key === "page-next-catalog")
assert.ok(catalogNext, "catalog pager has a next button")
catalogNext.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.offset, 12, "catalog next page requests offset 12")
const catalogPageTwo = page.render(view, {})
assert.ok(JSON.stringify(catalogPageTwo).includes("opencode-page-12"), "catalog page two shows the next slice")
const catalogPageThree = find(catalogPageTwo, (n) => n.type === "button" && n.props?.key === "page-catalog-3")
assert.ok(catalogPageThree, "catalog pager lists numbered pages")
catalogPageThree.props.onPress()
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.offset, 24, "numbered page jumps to its offset")
editor.SetText("page")
editor.Submitted.Fire("page")
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.offset, 0, "a new search returns to page one")
editor.SetText("")
editor.Changed.Fire("")

// 4e) OpenDock page links use its slug for scoped packages (owner--name), not a literal slash path.
rpcResults.market = (input) => ({
  at: Date.now(),
  total: 1,
  items: input.offset === 0 ? [entry("@magpie-community/opencode-kiro-auth")] : [],
  categories: [],
  counts,
})
const refreshForLink = find(page.render(view, {}), (n) => n.type === "iconButton" && n.props?.key === "refresh")
refreshForLink.props.onPress()
await new Promise((r) => setTimeout(r, 20))
const scopedTree = page.render(view, {})
const scopedTitle = find(scopedTree, (n) => n.props?.key === "title")
assert.ok(scopedTitle, "scoped plugin card has a clickable title")
scopedTitle.props.onPress()
assert.equal(lastExternal, "https://www.opendock.net/zh/plugins/magpie-community--opencode-kiro-auth", "scoped OpenDock link uses the page slug")
rpcResults.market = (input) => ({
  at: Date.now(),
  total: 25,
  items: many.slice(input.offset, input.offset + input.limit),
  categories: [{ id: "tools", label: "Tools", labelZh: "工具", count: 25 }],
  counts,
})

// 4f) Installed view is the whole inventory: an off-catalog npm plugin appears with its badge and update button,
// and the discovery filters/chips are hidden there.
const defaultMarket = rpcResults.market
const defaultUpdates = rpcResults.updates
const installedEntry = entry("unlisted-x", {
  title: "unlisted-x",
  description: "",
  descriptionZh: "",
  owner: "",
  stars: 0,
  downloads: 0,
  score: 0,
  category: "",
  label: "",
  labelZh: "",
  opencode: null,
  surfaces: [],
  health: "",
  keywords: "",
  installed: true,
  offCatalog: true,
  version: "2.0.0",
})
rpcResults.market = (input) =>
  input.installed
    ? {
        at: Date.now(),
        total: 2,
        items: [entry("opencode-alpha", { installed: true }), installedEntry],
        categories: [],
        counts,
      }
    : defaultMarket(input)
rpcResults.updates = () => ({
  items: [
    { name: "opencode-alpha", current: "1.0.0", latest: "1.0.0", repo: null, pending: false },
    { name: "unlisted-x", current: "1.0.0", latest: "2.0.0", repo: null, pending: true },
  ],
})
const tabsBeforeInstalled = find(page.render(view, {}), (n) => n.type === "tabs" && n.props?.key === "tabs")
tabsBeforeInstalled.props.onChange({ value: "installed" })
await new Promise((r) => setTimeout(r, 20))
const installedRefresh = find(page.render(view, {}), (n) => n.type === "iconButton" && n.props?.key === "refresh")
installedRefresh.props.onPress()
await new Promise((r) => setTimeout(r, 20))
const installedTree = page.render(view, {})
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.installed, true, "installed tab asks for the installed inventory")
assert.equal(find(installedTree, (n) => n.props?.key === "filters"), undefined, "discovery filters are hidden on Installed")
assert.equal(find(installedTree, (n) => n.props?.key === "chips"), undefined, "category chips are hidden on Installed")
const offCard = find(installedTree, (n) => n.props?.key === "card-unlisted-x")
assert.ok(offCard, "off-catalog installed package gets a card")
assert.ok(JSON.stringify(offCard).includes(catalogs.zh.offCatalogBadge), "off-catalog card shows the not-in-OpenDock badge")
assert.ok(JSON.stringify(offCard).includes(catalogs.zh.offCatalogDesc), "off-catalog card explains why it has no catalog metadata")
assert.ok(find(offCard, (n) => n.type === "button" && n.props?.key === "update"), "off-catalog card can update when npm has a newer version")
const installedTab = find(installedTree, (n) => n.type === "tabs" && n.props?.key === "tabs").props.items.find((i) => i.id === "installed")
assert.equal(installedTab.badge, "2", "Installed tab badge counts installed packages, not pending updates")
rpcResults.market = defaultMarket
rpcResults.updates = defaultUpdates
const tabsBack = find(page.render(view, {}), (n) => n.type === "tabs" && n.props?.key === "tabs")
tabsBack.props.onChange({ value: "discover" })
await new Promise((r) => setTimeout(r, 20))

// 4g) Preview loading is capped at 10 concurrent Images.Load calls, visible (top) cards first, and further tiles queue behind them.
// Let the previous search-box debounce settle before swapping in the queue fixture.
await new Promise((r) => setTimeout(r, 240))
const originalLoad = images.Load
const originalState = images.State
const originalQueueMarket = rpcResults.market
const originalQueuePreviews = rpcResults.previews
const queueRows = Array.from({ length: 8 }, (_, index) => entry(`queue-${index}`))
rpcResults.market = () => ({ at: Date.now(), total: queueRows.length, items: queueRows, categories: [], counts })
rpcResults.previews = (input) => ({
  items: input.names.map((name) => ({
    name,
    images: ["a", "b", "c"].map((file) => `https://raw.githubusercontent.com/acme/${name}/HEAD/${file}.png`),
  })),
})
const held = []
const heldStates = new Map()
images.Load = (src) => {
  const id = `held-${held.length}`
  held.push(src)
  heldStates.set(id, { status: "loading" })
  return id
}
images.State = (id) => heldStates.get(id) || originalState(id)
const queueRefresh = find(page.render(view, {}), (n) => n.type === "iconButton" && n.props?.key === "refresh")
queueRefresh.props.onPress()
await new Promise((r) => setTimeout(r, 30))
assert.equal(held.length, 10, "only ten image loads are in flight at once")
assert.deepEqual(
  held.slice(0, 4).map((src) => src.match(/acme\/([^/]+)\//)[1]),
  ["queue-0", "queue-1", "queue-2", "queue-3"],
  "visible cards' first screenshots load before anything else",
)
assert.deepEqual(
  held.slice(4, 8).map((src) => src.match(/acme\/([^/]+)\//)[1]),
  ["queue-0", "queue-1", "queue-2", "queue-3"],
  "visible cards' second screenshots come before lower cards",
)
assert.deepEqual(
  held.slice(8).map((src) => src.match(/acme\/([^/]+)\//)[1]),
  ["queue-4", "queue-5"],
  "remaining slots go to below-fold first screenshots",
)
assert.ok(!held.some((src) => src.endsWith("/c.png")), "cards load at most two previews; the rest stay in the gallery")
const queueTree = page.render(view, {})
assert.ok(find(queueTree, (n) => n.props?.key === "preview-loading-queue-0-0"), "pending tile keeps a placeholder")
assert.ok(find(queueTree, (n) => n.props?.key === "preview-loading-queue-6-0"), "below-fold cards stay queued without fetching")
heldStates.set("held-0", { status: "loaded", width: 640, height: 360 })
await new Promise((r) => setTimeout(r, 180))
assert.equal(held.length, 11, "a finished image frees one slot for the next queued tile")
assert.match(held[10], /acme\/queue-6\/HEAD\/a\.png$/, "next in queue is the next below-fold first screenshot")
const loadedQueueTree = page.render(view, {})
assert.ok(find(loadedQueueTree, (n) => n.type === "image" && n.props?.key === "preview-queue-0-0"), "loaded image appears while others wait")

// Restore the normal stubs and reload the regular fixture so the remaining checks see the usual page.
images.Load = originalLoad
images.State = originalState
rpcResults.market = originalQueueMarket
rpcResults.previews = originalQueuePreviews
const restoreRefresh = find(page.render(view, {}), (n) => n.type === "iconButton" && n.props?.key === "refresh")
restoreRefresh.props.onPress()
await new Promise((r) => setTimeout(r, 30))
const restoredTree = page.render(view, {})
assert.ok(find(restoredTree, (n) => n.props?.key === "card-opencode-page-0"), "normal fixture restored after queue test")
console.log("preview concurrency + priority ok")

// 4h) Narrow windows replace the horizontal chip row with a category dropdown.
narrowMode = true
const narrowTree = page.render(view, {})
const catSelect = find(narrowTree, (n) => n.type === "select" && n.props?.key === "cat-select")
assert.ok(catSelect, "narrow layout shows a category dropdown")
assert.equal(find(narrowTree, (n) => n.props?.key === "cat-tools"), undefined, "narrow layout hides the chip buttons")
catSelect.props.onChange({ value: "tools" })
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.category, "tools", "dropdown picks a category")
const catSelect2 = find(page.render(view, {}), (n) => n.type === "select" && n.props?.key === "cat-select")
catSelect2.props.onChange({ value: "all" })
await new Promise((r) => setTimeout(r, 20))
assert.equal(rpcCalls.filter((c) => c.method === "market").at(-1).input.category, null, "dropdown all clears the category")
narrowMode = false
const wideTree = page.render(view, {})
assert.ok(find(wideTree, (n) => n.props?.key === "chips" && n.type === "row"), "wide layout restores chips")
assert.equal(find(wideTree, (n) => n.props?.key === "cat-select"), undefined, "wide layout has no category dropdown")
console.log("category layout ok")

// 5) Header hidden -> slot renders null.
const headerStore = services.Store.Value("header", true)
// 6) commands run
for (const cmd of contributions.commands) console.log("command", cmd.id, cmd.title, "bind", cmd.bind)
// 7) UI nodes only have allowed node types
const allowed = new Set(["col", "row", "box", "frame", "text", "rich", "button", "iconButton", "switch", "field", "tabs", "badge", "spacer", "divider", "loader", "keybind", "dialogHeader", "icon", "image", "tooltip", "progressBar", "slider", "pill", "select", "segmented"])
const bad = new Set()
const check = (tree) =>
  walk(tree, (n) => {
    if (n.type && !allowed.has(n.type)) bad.add(n.type)
  })
check(tree2)
check(filtersTree)
check(toggleTree2)
check(toggleConfirm)
check(slotTree)
check(confirmTree)
check(npmTree)
check(npmConfirm)
check(installedNpmCard)
check(uninstallConfirm.render(view, { data: { name: "opencode-beta" } }))
// Confirm dialogs must redraw when opened for a different package in the same locale.
const installDialog = contributions.dialogs.find((d) => d.id === "confirm-install")
const uninstallDialog = contributions.dialogs.find((d) => d.id === "confirm-uninstall")
for (const dialog of [installDialog, uninstallDialog]) {
  dialog.render(view, { data: { name: "pkg-a" } })
  const versionA = memoVersions.get(dialog.id)
  const tree = dialog.render(view, { data: { name: "pkg-b" } })
  const versionB = memoVersions.get(dialog.id)
  assert.notEqual(versionA, versionB, `${dialog.id} memo version includes the package name`)
  assert.ok(JSON.stringify(tree).includes("pkg-b"), `${dialog.id} shows the current package`)
}
assert.ok(
  JSON.stringify(installDialog.render(view, { data: { name: "pkg-a" } })).includes("opencode.jsonc / opencode.json"),
  "install confirmation names both config files",
)
assert.equal(bad.size, 0, "unknown ui nodes: " + [...bad])
fs.rmSync(work, { recursive: true, force: true })
console.log("SMOKE OK")
