import assert from "node:assert/strict"
import fs from "node:fs"

// The TUI half runs in the CLI, but its flows are plain async functions; drive them against a stub host.
process.env.LANG = "zh_CN.UTF-8"
process.env.LC_ALL = ""
process.env.LC_MESSAGES = ""
const zh = JSON.parse(fs.readFileSync(new URL("../gui/locales/zh.json", import.meta.url), "utf8"))
const tui = (await import("../src/tui.ts")).default

const entry = (name, extra = {}) => ({
  name,
  title: name,
  version: "1.0.0",
  owner: "owner",
  avatar: null,
  description: "English description",
  descriptionZh: "中文描述",
  stars: 12,
  downloads: 3,
  score: 5,
  category: "tools",
  label: "Tools",
  labelZh: "工具",
  opencode: "v2",
  surfaces: ["server", "tui"],
  tuiOnly: false,
  health: "ok",
  pushedAt: Date.now(),
  keywords: "opencode-plugin",
  installed: false,
  ...extra,
})

const entries = [
  entry("opencode-tui", { title: "TUI Helper", description: "Terminal helper", descriptionZh: "终端助手", surfaces: ["tui"], tuiOnly: true }),
  entry("opencode-mixed", { title: "Mixed Helper", installed: true }),
]

const calls = []
const layers = []
const toasts = []
const alerts = []
const loadings = []
const selects = []
const confirms = []
const prompts = []
let selectQueue = []
let confirmQueue = []
let promptQueue = []
let jobPlans = {}
let npmHits = []
let rpc = null

const resetDialogs = () => {
  selectQueue = []
  confirmQueue = []
  promptQueue = []
  selects.length = 0
  confirms.length = 0
  prompts.length = 0
  toasts.length = 0
  alerts.length = 0
  loadings.length = 0
}

const ctx = {
  keymap: {
    layer(factory) {
      const layer = factory()
      layers.push(layer)
      return () => {}
    },
  },
  ui: {
    toast: { show: (options) => toasts.push(options) },
    dialog: {
      select: async (options) => {
        if (options.options.length === 1 && options.options[0].value === "__loading") {
          loadings.push(options)
          return new Promise(() => {})
        }
        selects.push(options)
        if (!selectQueue.length) throw new Error(`unexpected select dialog: ${options.title}`)
        return selectQueue.shift()
      },
      confirm: async (options) => {
        confirms.push(options)
        if (!confirmQueue.length) throw new Error(`unexpected confirm dialog: ${options.title}`)
        return confirmQueue.shift()
      },
      prompt: async (options) => {
        prompts.push(options)
        if (!promptQueue.length) throw new Error(`unexpected prompt dialog: ${options.title}`)
        return promptQueue.shift()
      },
      alert: async (options) => alerts.push(options),
    },
  },
  client: {
    rpc(definition) {
      assert.equal(definition.id, "plugin-market", "TUI calls the server plugin by its RPC id")
      return rpc
    },
  },
}

rpc = {
  async market(input) {
    calls.push({ method: "market", input })
    const items = input.installed ? entries.filter((item) => item.installed) : entries
    return {
      at: Date.now(),
      total: items.length,
      items,
      categories: [
        { id: "memory", label: "Memory & Context", labelZh: "记忆与上下文", count: 1 },
        { id: "tools", label: "Tools & Commands", labelZh: "工具与命令", count: 1 },
      ],
      counts: {},
    }
  },
  async updates(input) {
    calls.push({ method: "updates", input })
    return {
      items: [
        { name: "opencode-mixed", current: "1.0.0", latest: "2.0.0", repo: null, pending: true },
        { name: "unlisted-lib", current: "1.0.0", latest: "1.5.0", repo: null, pending: true },
      ],
    }
  },
  async toggles() {
    return { plugins: [], skills: [] }
  },
  async install(input) {
    calls.push({ method: "install", input })
    return { ok: true, error: null }
  },
  async update(input) {
    calls.push({ method: "update", input })
    return { ok: true, error: null }
  },
  async uninstall(input) {
    calls.push({ method: "uninstall", input })
    return { ok: true, error: null }
  },
  async job(input) {
    calls.push({ method: "job", input })
    const plan = jobPlans[input.name]
    if (!plan || !plan.length) return { state: "done", ok: true, error: null }
    return plan.length > 1 ? plan.shift() : plan[0]
  },
  async npmSearch(input) {
    calls.push({ method: "npmSearch", input })
    return { items: npmHits }
  },
}

await tui.setup(ctx)

// Command registration: one global layer with a palette + slash command, no extra keyboard bind.
assert.equal(layers.length, 1, "TUI registers one keymap layer")
const layer = layers[0]
assert.equal(layer.mode, "global")
const command = layer.commands.find((item) => item.id === "plugin-market.tui.open")
assert.ok(command, "TUI command is registered")
assert.equal(command.palette, true, "command is in the palette")
assert.deepEqual(command.slash, { name: "market", arguments: true }, "slash command is /market with arguments")
assert.equal(command.group, zh["cli.group"], "palette group is localized")
assert.equal(command.title, zh["command"], "command title is localized")
console.log("tui: command registration ok")

const realSetTimeout = globalThis.setTimeout
const runCommand = async (input) => {
  // waitJob sleeps between polls; compress timers so the stub job settles immediately.
  globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args)
  try {
    await command.run(input)
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
}
const lastAlert = () => alerts.at(-1)
const callsOf = (method) => calls.filter((call) => call.method === method)

// 1) Browse the TUI catalog, search inside the dialog, install a TUI-only plugin.
resetDialogs()
calls.length = 0
selectQueue = ["browse", "opencode-tui", "install", "confirm", undefined, undefined]
jobPlans = { "opencode-tui": [{ state: "running", ok: false, error: null }, { state: "done", ok: true, error: null, restart: true }] }
await runCommand()
const marketCall = callsOf("market").at(-1)
assert.equal(marketCall.input.opencode, "tui", "browse asks for TUI-compatible plugins")
assert.equal(marketCall.input.limit, 5000, "browse fetches the whole TUI list")
assert.equal(selects[0].options.length, 5, "menu has browse, installed, npm search, by-name install and refresh")
assert.ok(loadings.some((dialog) => dialog.title === zh["cli.browse"]), "browse shows a loading dialog while the catalog loads")
const listDialog = selects[1]
assert.match(listDialog.title, /\(2\)/, "browse dialog shows the TUI result count")
const mixedOption = listDialog.options.find((option) => option.value === "opencode-mixed")
const tuiOption = listDialog.options.find((option) => option.value === "opencode-tui")
assert.match(mixedOption.title, /✓/, "installed entries carry a check mark")
assert.match(tuiOption.description, /仅 TUI/, "TUI-only entries are tagged")
const searched = listDialog.search("opencode-mixed", listDialog.options)
assert.equal(searched[0].value, "opencode-mixed", "dialog search ranks by the shared fuzzy search")
const actionDialog = selects[2]
assert.deepEqual(actionDialog.options.map((option) => option.value), ["install", "details", "back"], "uninstalled entry offers install, details and back")
assert.equal(confirms.length, 0, "install confirmation no longer uses the confirm dialog whose default button installs")
const confirmDialog = selects[3]
assert.equal(confirmDialog.title, zh["confirmTitle"])
assert.deepEqual(confirmDialog.options.map((option) => option.value), ["cancel", "confirm"], "Cancel is the first (default) option")
assert.match(confirmDialog.options[1].description, /opencode-tui@1\.0\.0/, "confirmation names the package and version")
assert.ok(confirmDialog.options[1].description.includes(zh["cli.confirmRisk"]), "confirmation carries the risk warning")
assert.deepEqual(callsOf("install").map((call) => call.input), [{ name: "opencode-tui" }], "install RPC called with the package name")
assert.equal(callsOf("job").length, 2, "install job is polled until it settles")
assert.equal(lastAlert().message, zh["cli.tuiRestart"].replace("{{name}}", "opencode-tui"), "TUI-only install tells the user to restart")
assert.equal(lastAlert().title, zh["title"])
assert.equal(selectQueue.length, 0, "the menu loop ended after Esc")
console.log("tui: browse + install ok")

// 2) Installed list shows the pending update and updates the plugin.
resetDialogs()
calls.length = 0
selectQueue = ["installed", "opencode-mixed", "update", undefined]
confirmQueue = [true]
jobPlans = { "opencode-mixed": [{ state: "done", ok: true, error: null }] }
await runCommand()
const installedMarket = callsOf("market").at(-1)
assert.equal(installedMarket.input.installed, true, "installed view filters to installed plugins")
assert.equal(installedMarket.input.opencode, null, "installed view does not restrict surfaces")
const installedRow = selects[1].options.find((option) => option.value === "opencode-mixed")
assert.ok(installedRow.title.includes("→ 2.0.0"), "installed row shows the available version")
assert.equal(selects[1].options[0].value, "__update_all", "pending updates offer Update all at the top")
const synthetic = selects[1].options.find((option) => option.value === "unlisted-lib")
assert.ok(synthetic, "installed view includes unlisted npm plugins so they can be updated or removed")
assert.ok(synthetic.title.includes("v1.0.0") && synthetic.title.includes("→ 1.5.0"), "unlisted row shows installed and latest versions")
const updateActions = selects[2].options.filter((option) => option.value === "update")
assert.equal(updateActions.length, 1, "pending update is offered as an action")
assert.deepEqual(callsOf("update").map((call) => call.input), [{ name: "opencode-mixed" }], "update RPC called")
assert.equal(lastAlert().message, zh["cli.updatedOk"].replace("{{name}}", "opencode-mixed"))
console.log("tui: installed + update ok")

// 3) Uninstall asks first and removes the plugin.
resetDialogs()
calls.length = 0
selectQueue = ["installed", "opencode-mixed", "uninstall", undefined]
confirmQueue = [true]
await runCommand()
assert.equal(confirms[0].title, zh["cli.uninstallTitle"].replace("{{name}}", "opencode-mixed"))
assert.equal(confirms[0].message, zh["cli.uninstallBody"])
assert.deepEqual(callsOf("uninstall").map((call) => call.input), [{ name: "opencode-mixed" }], "uninstall RPC called")
assert.equal(lastAlert().message, zh["cli.uninstalledOk"].replace("{{name}}", "opencode-mixed"))
console.log("tui: uninstall ok")

// 4) Search npm for plugins OpenDock has not listed, then install one.
resetDialogs()
calls.length = 0
selectQueue = ["npm", "unlisted-tui", "confirm", undefined]
promptQueue = ["memory"]
npmHits = [
  { name: "unlisted-tui", version: "2.0.0", description: "TUI only plugin", repo: null, tuiOnly: true, installed: false },
]
jobPlans = { "unlisted-tui": [{ state: "running", ok: false, error: null }, { state: "done", ok: true, error: null, restart: true }] }
await runCommand()
assert.equal(prompts[0].title, zh["cli.searchNpm"])
assert.deepEqual(callsOf("npmSearch").map((call) => call.input), [{ query: "memory", limit: 20, offset: 0 }], "npm search RPC called")
assert.ok(loadings.some((dialog) => dialog.title === zh["cli.searchNpm"]), "npm search shows a loading dialog while waiting on npm")
const npmOptions = selects[1].options
assert.equal(npmOptions[0].title, "unlisted-tui@2.0.0 · 仅 TUI", "unlisted hit shows version and CLI-only tag")
assert.ok(npmOptions[0].description.includes(zh["cli.npmSource"]), "unlisted hit is marked as not reviewed")
const npmConfirm = selects[2]
assert.equal(npmConfirm.title, zh["confirmTitle"])
assert.deepEqual(npmConfirm.options.map((option) => option.value), ["cancel", "confirm"], "install confirmation defaults to Cancel")
assert.ok(npmConfirm.options[1].description.includes(zh["cli.npmSource"]), "confirmation repeats the unlisted warning")
assert.ok(npmConfirm.options[1].description.includes(zh["cli.confirmRisk"]), "confirmation repeats the risk warning")
assert.deepEqual(callsOf("install").map((call) => call.input), [{ name: "unlisted-tui" }], "unlisted plugin installs by name")
assert.equal(lastAlert().message, zh["cli.tuiRestart"].replace("{{name}}", "unlisted-tui"))
console.log("tui: npm search + install ok")

// 4b) Esc (or Cancel) on the install confirmation returns to the same npm results list, not the main menu.
resetDialogs()
calls.length = 0
selectQueue = ["npm", "unlisted-tui", undefined, undefined, undefined]
promptQueue = ["memory"]
await runCommand()
assert.equal(selects[0].title, zh["cli.title"])
assert.match(selects[1].title, /\(1\)/, "first dialog is the npm result list")
assert.equal(selects[2].title, zh["confirmTitle"], "second dialog is the install confirmation")
assert.match(selects[3].title, /\(1\)/, "Esc on confirmation reopens the npm result list")
assert.equal(selects[3].options[0].value, "unlisted-tui")
assert.equal(selects[4].title, zh["cli.title"], "Esc on the result list then returns to the main menu")
assert.equal(callsOf("install").length, 0, "cancelling never starts an install")
console.log("tui: confirmation cancel returns to npm results")

// 5) Empty npm results for a non-package query alert instead of opening an empty list.
resetDialogs()
selectQueue = ["npm", undefined]
promptQueue = ["no such plugin"]
npmHits = []
await runCommand()
assert.equal(alerts.at(-1).message, zh["cli.npmEmpty"], "empty npm search explains itself")
console.log("tui: empty npm search ok")

// 5b) A single-word search that happens to be a valid npm name is not offered as a direct install.
resetDialogs()
calls.length = 0
selectQueue = ["npm", undefined]
promptQueue = ["nothing"]
npmHits = []
await runCommand()
assert.equal(lastAlert().message, zh["cli.npmEmpty"], "an ordinary word with no npm hits only reports empty results")
assert.equal(callsOf("install").length, 0, "an ordinary word never opens a package install")

// 6) Failed npm search surfaces the translated error in an alert instead of a dimmed toast.
resetDialogs()
selectQueue = ["npm", undefined]
promptQueue = ["boom"]
const originalNpmSearch = rpc.npmSearch
rpc.npmSearch = async () => {
  throw { type: "rpc", message: "err.npmSearchFailed HTTP 500" }
}
await runCommand()
rpc.npmSearch = originalNpmSearch
assert.equal(lastAlert().title, zh["title"])
assert.match(lastAlert().message, /^npm 搜索失败： HTTP 500$/, "server error key is translated with its detail")
console.log("tui: npm search error ok")

// 7) An exact package name with no npm hits offers a direct install from the npm search flow.
resetDialogs()
calls.length = 0
selectQueue = ["npm", "confirm", undefined]
promptQueue = ["opencode-custom"]
npmHits = []
jobPlans = { "opencode-custom": [{ state: "done", ok: true, error: null }] }
await runCommand()
assert.equal(prompts[0].title, zh["cli.searchNpm"])
assert.equal(selects[1].title, zh["confirmTitle"], "no npm hits + exact package name asks for direct-install confirmation")
assert.ok(selects[1].options[1].description.includes("opencode-custom") && selects[1].options[1].description.includes(zh["cli.npmSource"]))
assert.deepEqual(callsOf("install").map((call) => call.input), [{ name: "opencode-custom" }], "direct install calls install RPC")
assert.equal(lastAlert().message, zh["cli.installedOk"].replace("{{name}}", "opencode-custom"))
console.log("tui: direct install from npm search ok")

// 7b) When npm search has other hits, the exact package name is still offered as a direct-install option.
resetDialogs()
calls.length = 0
selectQueue = ["npm", "__direct__", "confirm", undefined]
promptQueue = ["opencode-custom"]
npmHits = [{ name: "unlisted-tui", version: "2.0.0", description: "TUI only plugin", repo: null, tuiOnly: true, installed: false }]
jobPlans = { "opencode-custom": [{ state: "done", ok: true, error: null }] }
await runCommand()
const directList = selects[1]
assert.equal(directList.options[0].value, "__direct__", "results add a direct-install option for the exact package name")
assert.equal(directList.options[0].title, zh["cli.installExact"].replace("{{name}}", "opencode-custom"))
assert.equal(selects[2].title, zh["confirmTitle"])
assert.deepEqual(callsOf("install").map((call) => call.input), [{ name: "opencode-custom" }])
console.log("tui: direct install option in npm results ok")

// 7c) Invalid package names with no npm hits report empty results and never install.
resetDialogs()
calls.length = 0
selectQueue = ["npm", undefined]
promptQueue = ["???"]
npmHits = []
await runCommand()
assert.equal(lastAlert().message, zh["cli.npmEmpty"], "invalid name with no npm hits reports empty results")
assert.equal(callsOf("install").length, 0, "invalid name never calls install")
console.log("tui: invalid package name rejected")

// 8) Refresh bypasses the server cache, shows a loading dialog, and reports success in an alert.
resetDialogs()
calls.length = 0
selectQueue = ["refresh", undefined]
await runCommand()
assert.equal(callsOf("market").at(-1).input.refresh, true, "refresh passes refresh: true")
assert.ok(loadings.some((dialog) => dialog.title === zh["refresh"]), "refresh shows a loading dialog while the catalog refreshes")
assert.equal(lastAlert().message, zh["cli.refreshDone"], "refresh reports completion in a visible alert")
console.log("tui: refresh ok")

// 9) /market with an argument opens the filtered list directly and skips the menu.
resetDialogs()
selectQueue = ["opencode-tui", "back", undefined]
await runCommand("终端助手")
assert.match(selects[0].title, /\(1\)/, "argument filters the list before showing it")
assert.equal(selects[0].options[0].value, "opencode-tui", "filtered list contains the matching plugin")
assert.match(selects[1].title, /opencode-tui@1\.0\.0/, "entry action dialog opens")
assert.match(selects[2].title, /\(1\)/, "Back returns to the filtered list")
assert.equal(selects.length, 3, "Esc on the list ends the /market argument flow")
console.log("tui: slash argument ok")

// 10) Search ranks real matches by popularity/upkeep, marks the best match, and drops fuzzy noise.
resetDialogs()
calls.length = 0
const originalMarket = rpc.market
const rankedEntries = [
  entry("opencode-tavily-quota", { title: "Tavily Quota", stars: 0, downloads: 451, health: "warn" }),
  entry("@joe-broadhead/opencode-tavily", { title: "Tavily Search", stars: 1, downloads: 628, health: "warn" }),
  entry("@tavily/opencode-plugin", { title: "Tavily Plugin", stars: 504, downloads: 3870, health: "ok" }),
  entry("opencode-tailnet", { title: "Tailnet", description: "Private network", descriptionZh: "私有网络" }),
  entry("opencode-helper", { title: "Helper", description: "Plugin helper", descriptionZh: "插件助手" }),
]
rpc.market = async (input) => {
  calls.push({ method: "market", input })
  return { at: Date.now(), total: rankedEntries.length, items: rankedEntries, categories: [], counts: {} }
}
selectQueue = ["refresh", "browse", "opencode-tavily-quota", "back", undefined, undefined]
await runCommand()
const rankedDialog = selects[2]
const ranked = rankedDialog.search("tavily", rankedDialog.options)
assert.equal(ranked[0].value, "@tavily/opencode-plugin", "the popular, healthy plugin ranks first")
assert.equal(ranked[0].footer, zh["cli.bestMatch"], "the top search result is marked as the best match")
assert.ok(!ranked.some((option) => option.value === "opencode-tailnet"), "fuzzy-only noise is dropped when real matches exist")
assert.match(ranked[0].description, /↓3\.9k/, "summary shows monthly downloads")
assert.match(ranked[0].description, /★504/, "summary shows stars")
assert.match(ranked[0].description, new RegExp(zh["healthy"]), "summary shows maintenance health")
assert.match(ranked[0].description, /中文描述/, "summary keeps the localized description")
const shortQuery = rankedDialog.search("ta", rankedDialog.options)
assert.ok(shortQuery.every((option) => /ta/i.test(option.value) || /ta/i.test(option.title)), "short queries only match names/titles")
assert.ok(!rankedDialog.search("gi", rankedDialog.options).some((option) => option.value === "opencode-helper"), "short queries do not match the middle of a word such as plugin")
rpc.market = originalMarket
console.log("tui: search ranking + best match ok")

// 11) Details shows the full description and stats, then returns to the action dialog.
resetDialogs()
selectQueue = ["refresh", "browse", "opencode-mixed", "details", "back", undefined, undefined]
await runCommand()
assert.match(selects[3].title, /opencode-mixed@1\.0\.0/, "action dialog opens before details")
const detailsAlert = alerts.at(-1)
assert.equal(detailsAlert.title, "Mixed Helper", "details alert is titled with the plugin")
assert.match(detailsAlert.message, /中文描述/, "details shows the full description")
assert.match(detailsAlert.message, new RegExp(zh["byDownloads"]), "details shows downloads")
assert.match(detailsAlert.message, new RegExp(zh["health"]), "details shows maintenance health")
assert.match(detailsAlert.message, new RegExp(zh["category"]), "details shows category")
assert.match(selects[4].title, /opencode-mixed@1\.0\.0/, "closing details returns to the action dialog")
console.log("tui: details ok")

// 12) Update all updates every pending plugin in one go.
resetDialogs()
calls.length = 0
selectQueue = ["installed", "__update_all", undefined]
confirmQueue = [true]
jobPlans = {
  "opencode-mixed": [{ state: "done", ok: true, error: null }],
  "unlisted-lib": [{ state: "done", ok: true, error: null }],
}
await runCommand()
assert.equal(confirms[0].title, zh["updateAll"], "Update all asks for confirmation first")
assert.deepEqual(
  callsOf("update").map((call) => call.input),
  [{ name: "opencode-mixed" }, { name: "unlisted-lib" }],
  "Update all updates every pending plugin",
)
console.log("tui: update all ok")

// 13) npm results show downloads/stars and can be filtered in place.
resetDialogs()
calls.length = 0
selectQueue = ["npm", "unlisted-tui", undefined, undefined, undefined]
promptQueue = ["memory"]
npmHits = [
  {
    name: "unlisted-tui",
    version: "2.0.0",
    description: "TUI only plugin",
    repo: null,
    tuiOnly: true,
    installed: false,
    downloads: 12345,
    stars: 45,
  },
]
await runCommand()
const npmList = selects[1]
assert.match(npmList.options[0].description, /↓12\.3k/, "npm hit shows downloads")
assert.match(npmList.options[0].description, /★45/, "npm hit shows stars")
assert.equal(npmList.search("tui", npmList.options).length, 1, "npm results can be filtered by text")
console.log("tui: npm stats + filter ok")

// 14) Filters menu sets category/health/min stars/sort and browse sends them to the server.
resetDialogs()
calls.length = 0
selectQueue = ["filters", "category:memory", "health:ok", "stars:100", "sort:downloads", "done", "browse", undefined, undefined]
await runCommand()
const filterDialog = selects[1]
assert.ok(filterDialog.options.some((option) => option.value === "category:memory" && option.category === zh["category"]), "category options are grouped")
assert.ok(filterDialog.options.some((option) => option.value === "health:ok" && option.category === zh["health"]), "health options are grouped")
assert.ok(filterDialog.options.some((option) => option.value === "stars:100" && option.category === zh["starsTitle"]), "star options are grouped")
assert.ok(filterDialog.options.some((option) => option.value === "sort:downloads" && option.category === zh["sortField"]), "sort options are grouped")
const menuAfter = selects[6]
assert.match(menuAfter.options[0].title, /记忆与上下文/, "browse menu shows the active filter summary")
assert.match(menuAfter.options[2].title, /\(4\)/, "filters menu shows the active filter count")
const filteredBrowse = callsOf("market").at(-1)
assert.equal(filteredBrowse.input.category, "memory", "category filter is sent to the server")
assert.equal(filteredBrowse.input.health, "ok", "health filter is sent to the server")
assert.equal(filteredBrowse.input.minStars, 100, "minimum stars filter is sent to the server")
assert.equal(filteredBrowse.input.sort, "downloads", "sort choice is sent to the server")
assert.equal(filteredBrowse.input.opencode, "tui", "filters keep the TUI compatibility view")
console.log("tui: filters menu ok")

// 14b) Clear resets every filter.
resetDialogs()
calls.length = 0
selectQueue = ["filters", "clear", "done", "browse", undefined, undefined]
await runCommand()
const clearedBrowse = callsOf("market").at(-1)
assert.equal(clearedBrowse.input.category, null, "clear resets category")
assert.equal(clearedBrowse.input.health, null, "clear resets health")
assert.equal(clearedBrowse.input.minStars, null, "clear resets minimum stars")
assert.equal(clearedBrowse.input.sort, "score", "clear resets sort")
console.log("tui: clear filters ok")

console.log("tui checks passed")
