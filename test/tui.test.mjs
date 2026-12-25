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
    return { at: Date.now(), total: items.length, items, categories: [], counts: {} }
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
const lastToast = () => toasts.at(-1)
const callsOf = (method) => calls.filter((call) => call.method === method)

// 1) Browse the TUI catalog, search inside the dialog, install a TUI-only plugin.
resetDialogs()
calls.length = 0
selectQueue = ["browse", "opencode-tui", "install", undefined]
confirmQueue = [true]
jobPlans = { "opencode-tui": [{ state: "running", ok: false, error: null }, { state: "done", ok: true, error: null, restart: true }] }
await runCommand()
const marketCall = callsOf("market").at(-1)
assert.equal(marketCall.input.opencode, "tui", "browse asks for TUI-compatible plugins")
assert.equal(marketCall.input.limit, 5000, "browse fetches the whole TUI list")
assert.equal(selects[0].options.length, 5, "menu has browse, installed, npm search, by-name install and refresh")
const listDialog = selects[1]
assert.match(listDialog.title, /\(2\)/, "browse dialog shows the TUI result count")
const mixedOption = listDialog.options.find((option) => option.value === "opencode-mixed")
const tuiOption = listDialog.options.find((option) => option.value === "opencode-tui")
assert.match(mixedOption.title, /✓/, "installed entries carry a check mark")
assert.match(tuiOption.description, /仅 TUI/, "TUI-only entries are tagged")
const searched = listDialog.search("opencode-mixed", listDialog.options)
assert.equal(searched[0].value, "opencode-mixed", "dialog search ranks by the shared fuzzy search")
const actionDialog = selects[2]
assert.deepEqual(actionDialog.options.map((option) => option.value), ["install", "back"], "uninstalled entry offers install and back")
assert.equal(confirms.length, 1, "install asks for confirmation")
assert.match(confirms[0].message, /opencode-tui/, "confirmation names the package")
assert.ok(confirms[0].message.includes(zh["confirmBody"]), "confirmation carries the trust warning")
assert.deepEqual(callsOf("install").map((call) => call.input), [{ name: "opencode-tui" }], "install RPC called with the package name")
assert.equal(callsOf("job").length, 2, "install job is polled until it settles")
assert.equal(lastToast().message, zh["cli.tuiRestart"].replace("{{name}}", "opencode-tui"), "TUI-only install tells the user to restart")
assert.equal(lastToast().variant, "success")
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
assert.ok(selects[1].options[0].title.includes("→ 2.0.0"), "installed row shows the available version")
const synthetic = selects[1].options.find((option) => option.value === "unlisted-lib")
assert.ok(synthetic, "installed view includes unlisted npm plugins so they can be updated or removed")
assert.ok(synthetic.title.includes("v1.0.0") && synthetic.title.includes("→ 1.5.0"), "unlisted row shows installed and latest versions")
const updateActions = selects[2].options.filter((option) => option.value === "update")
assert.equal(updateActions.length, 1, "pending update is offered as an action")
assert.deepEqual(callsOf("update").map((call) => call.input), [{ name: "opencode-mixed" }], "update RPC called")
assert.equal(lastToast().message, zh["cli.updatedOk"].replace("{{name}}", "opencode-mixed"))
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
assert.equal(lastToast().message, zh["cli.uninstalledOk"].replace("{{name}}", "opencode-mixed"))
console.log("tui: uninstall ok")

// 4) Search npm for plugins OpenDock has not listed, then install one.
resetDialogs()
calls.length = 0
selectQueue = ["npm", "unlisted-tui", undefined]
promptQueue = ["memory"]
confirmQueue = [true]
npmHits = [
  { name: "unlisted-tui", version: "2.0.0", description: "TUI only plugin", repo: null, tuiOnly: true, installed: false },
]
jobPlans = { "unlisted-tui": [{ state: "running", ok: false, error: null }, { state: "done", ok: true, error: null, restart: true }] }
await runCommand()
assert.equal(prompts[0].title, zh["cli.searchNpm"])
assert.deepEqual(callsOf("npmSearch").map((call) => call.input), [{ query: "memory", limit: 20, offset: 0 }], "npm search RPC called")
const npmOptions = selects[1].options
assert.equal(npmOptions[0].title, "unlisted-tui@2.0.0 · 仅 TUI", "unlisted hit shows version and CLI-only tag")
assert.ok(npmOptions[0].description.includes(zh["cli.npmSource"]), "unlisted hit is marked as not reviewed")
assert.ok(confirms[0].message.includes(zh["cli.npmSource"]), "confirmation repeats the unlisted warning")
assert.deepEqual(callsOf("install").map((call) => call.input), [{ name: "unlisted-tui" }], "unlisted plugin installs by name")
assert.equal(lastToast().message, zh["cli.tuiRestart"].replace("{{name}}", "unlisted-tui"))
console.log("tui: npm search + install ok")

// 5) Empty npm results alert instead of opening an empty list.
resetDialogs()
selectQueue = ["npm", undefined]
promptQueue = ["nothing"]
npmHits = []
await runCommand()
assert.equal(alerts.at(-1).message, zh["cli.npmEmpty"], "empty npm search explains itself")
console.log("tui: empty npm search ok")

// 6) Failed npm search surfaces the translated error and returns to the menu.
resetDialogs()
selectQueue = ["npm", undefined]
promptQueue = ["boom"]
const originalNpmSearch = rpc.npmSearch
rpc.npmSearch = async () => {
  throw { type: "rpc", message: "err.npmSearchFailed HTTP 500" }
}
await runCommand()
rpc.npmSearch = originalNpmSearch
assert.equal(lastToast().variant, "error")
assert.match(lastToast().message, /^npm 搜索失败： HTTP 500$/, "server error key is translated with its detail")
console.log("tui: npm search error ok")

// 7) Install an arbitrary npm package by name.
resetDialogs()
calls.length = 0
selectQueue = ["name", undefined]
promptQueue = ["opencode-custom"]
confirmQueue = [true]
jobPlans = { "opencode-custom": [{ state: "done", ok: true, error: null }] }
await runCommand()
assert.equal(prompts[0].title, zh["cli.installByName"])
assert.ok(confirms[0].message.includes("opencode-custom") && confirms[0].message.includes(zh["cli.npmSource"]))
assert.deepEqual(callsOf("install").map((call) => call.input), [{ name: "opencode-custom" }], "by-name install calls install RPC")
assert.equal(lastToast().message, zh["cli.installedOk"].replace("{{name}}", "opencode-custom"))
console.log("tui: install by name ok")

// 8) Refresh bypasses the server cache.
resetDialogs()
calls.length = 0
selectQueue = ["refresh", undefined]
await runCommand()
assert.equal(callsOf("market").at(-1).input.refresh, true, "refresh passes refresh: true")
assert.equal(lastToast().message, zh["cli.refreshDone"], "refresh reports completion")
console.log("tui: refresh ok")

// 9) /market with an argument opens the filtered list directly and skips the menu.
resetDialogs()
selectQueue = ["opencode-tui", "back"]
await runCommand("终端助手")
assert.match(selects[0].title, /\(1\)/, "argument filters the list before showing it")
assert.equal(selects[0].options[0].value, "opencode-tui", "filtered list contains the matching plugin")
assert.equal(selects.length, 2, "no menu when /market has an argument")
console.log("tui: slash argument ok")

console.log("tui checks passed")
