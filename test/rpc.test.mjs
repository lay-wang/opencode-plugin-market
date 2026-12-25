import assert from "node:assert/strict"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Every RPC handler must return a Promise: the 2.6 plugin runtime calls .then on the handler result.
// This drives each handler through the real plugin setup against a throwaway config directory and catalog cache.
const root = await mkdtemp(join(tmpdir(), "opencode-market-rpc-"))
const previousXdg = process.env.XDG_CONFIG_HOME
const previousHome = process.env.HOME
const previousFetch = globalThis.fetch
try {
  process.env.XDG_CONFIG_HOME = join(root, "xdg")
  const home = join(root, "home")
  process.env.HOME = home
  // A fake CLI that always succeeds, so download paths never reach the real npm client.
  const fakeCli = join(home, "Library/Application Support/ai.opencode.desktop/cli/9.9.9/opencode-cli")
  await mkdir(join(home, "Library/Application Support/ai.opencode.desktop/cli/9.9.9"), { recursive: true })
  await writeFile(fakeCli, "#!/bin/sh\nexit 0\n")
  await chmod(fakeCli, 0o755)
  const configDir = join(root, "xdg", "opencode")
  await mkdir(configDir, { recursive: true })
  const configPath = join(configDir, "opencode.jsonc")
  const jsonPath = join(configDir, "opencode.json")
  await writeFile(configPath, '{\n  "plugins": []\n}\n')

  const source = await readFile(new URL("../src/index.ts", import.meta.url), "utf8")
  const cacheVersion = Number(/const CACHE_V = (\d+)/.exec(source)?.[1])
  assert.ok(cacheVersion > 0, "CACHE_V is readable from src/index.ts")
  const cacheDir = join(configDir, "plugin-market")
  await mkdir(cacheDir, { recursive: true })
  await writeFile(
    join(cacheDir, ".catalog.json"),
    JSON.stringify({ v: cacheVersion, at: Date.now(), items: [], categories: [] }),
  )

  const { default: plugin } = await import("../src/index.ts")
  let definition
  let handlers
  let runtime = []
  await plugin.setup({
    plugin: { list: async () => runtime },
    skill: { list: async () => [] },
    rpc: {
      register: async (def, map) => {
        definition = def
        handlers = map
      },
    },
  })
  assert.deepEqual(Object.keys(handlers).sort(), Object.keys(definition.methods).sort(), "every RPC method has a handler")

  const call = async (name, input) => {
    const value = handlers[name](input, { signal: new AbortController().signal, error: () => new Error("unexpected") })
    assert.equal(typeof value?.then, "function", `${name} returns a Promise`)
    return await value
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  const unknownJob = await call("job", { name: "absent" })
  assert.deepEqual(unknownJob, { state: "missing", ok: false, error: "err.noJob" }, "unknown jobs are not reported as success")

  const query = {
    query: "",
    installed: false,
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
    limit: 50,
    refresh: false,
  }
  const before = await call("market", query)
  assert.equal(before.items.length, 0, "market reads the cached empty catalog")

  const catalog = {
    categories: [{ id: "tools", name: "Tools", nameZh: "工具", description: "", descriptionZh: "" }],
    plugins: [
      {
        name: "demo-plugin",
        title: "Demo",
        version: "1.0.0",
        owner: "owner",
        description: "demo description",
        descriptionZh: "演示说明",
        stars: 1,
        downloadsMonth: 2,
        score: 3,
        category: "tools",
        opencode: "v2",
        surfaces: ["server"],
        health: "ok",
        updatedAt: new Date().toISOString(),
        keywords: ["opencode-plugin"],
      },
    ],
  }
  const catalogFetches = []
  globalThis.fetch = async (url) => {
    const href = String(url)
    catalogFetches.push(href)
    const body = structuredClone(catalog)
    if (href.includes("locale=zh")) {
      body.plugins[0].description = "中文说明"
      body.categories[0].name = "工具"
    }
    return { ok: true, status: 200, json: async () => body }
  }
  const refreshed = await call("market", { ...query, refresh: true })
  assert.deepEqual(
    refreshed.items.map((item) => item.name),
    ["demo-plugin"],
    "refresh skips the cached catalog and fetches immediately",
  )
  assert.ok(catalogFetches.some((url) => url.includes("locale=zh")), "catalog refresh also requests the Chinese locale")
  assert.equal(refreshed.items[0].descriptionZh, "中文说明", "Chinese descriptions come from the locale=zh catalog")
  assert.equal(refreshed.items[0].labelZh, "工具", "Chinese category labels come from the locale=zh catalog")
  globalThis.fetch = previousFetch

  assert.deepEqual(await call("updates", {}), { items: [] }, "updates reads installed specs and npm versions")
  assert.deepEqual(await call("toggles", {}), { plugins: [], skills: [] }, "toggles reads plugins and skills")

  const badName = "bad name!"
  const installStarted = await call("install", { name: badName })
  assert.equal(installStarted.ok, true, "install starts a job and returns immediately")
  let job
  for (let i = 0; i < 50; i++) {
    job = await call("job", { name: badName })
    if (job.state === "done") break
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(job.state, "done", "install job settles")
  assert.equal(job.ok, false, "install job carries failure")
  assert.equal(job.error, "err.badName", "install job keeps the validation error")
  await settle()

  const updateStarted = await call("update", { name: badName })
  assert.equal(updateStarted.ok, true, "update starts a job and returns immediately")
  for (let i = 0; i < 50; i++) {
    job = await call("job", { name: badName })
    if (job.state === "done") break
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(job.ok, false, "update job carries failure")
  assert.equal(job.error, "err.badName", "update job keeps the validation error")
  await settle()

  assert.deepEqual(await call("setEnabled", { id: "x", enabled: false }), { ok: true, error: null }, "setEnabled disables")
  assert.match(await readFile(configPath, "utf8"), /"-x"/, "setEnabled wrote the disabled line")
  assert.deepEqual(await call("uninstall", { name: "x" }), { ok: false, error: "err.notConfigured" }, "uninstall not configured")
  assert.deepEqual(await call("removeSpec", { spec: "-absent", id: "nobody" }), { ok: false, error: "err.notConfigured" }, "removeSpec not configured")

  // Uninstall removes every copy of a plugin, in both files and inside one file.
  await writeFile(configPath, '{\n  "plugins": [\n    "dup-pkg@1.0.0",\n    "dup-pkg@1.0.0"\n  ]\n}\n')
  await writeFile(jsonPath, '{"plugins":["dup-pkg@1.0.0"]}\n')
  runtime = []
  assert.deepEqual(await call("uninstall", { name: "dup-pkg" }), { ok: true, error: null }, "uninstall removes all copies")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [], "uninstall cleared the jsonc file")
  assert.deepEqual(JSON.parse(await readFile(jsonPath, "utf8")).plugins, [], "uninstall cleared the json file")
  await rm(jsonPath)

  // A failed npm lookup must not be cached, and the next update check retries it.
  await writeFile(configPath, '{"plugins":["npm-retry@1.0.0"]}\n')
  runtime = [{ id: "npm-retry", source: { target: "npm-retry@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) })
  let checked = await call("updates", {})
  assert.equal(checked.items[0].latest, null, "failed npm lookup has no version")
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ version: "2.0.0", repository: "github:a/b" }),
  })
  checked = await call("updates", {})
  assert.equal(checked.items[0].latest, "2.0.0", "next update check retries the failed npm lookup")
  assert.equal(checked.items[0].pending, true, "newer npm version is pending")
  assert.equal(checked.items[0].repo, "https://github.com/a/b", "github shorthand repository URL is normalized")
  globalThis.fetch = previousFetch

  // A new version that fails to load is rolled back to the old spec in config.
  await writeFile(configPath, '{\n  "plugins": [\n    "slow-pkg@1.0.0"\n  ]\n}\n')
  runtime = [{ id: "slow-pkg", source: { target: "slow-pkg@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
  globalThis.fetch = async () => {
    runtime = [{ id: "slow-pkg", source: { target: "slow-pkg@1.0.0", version: "2.0.0" }, state: { status: "error", error: "boom" } }]
    return { ok: true, status: 200, json: async () => ({ version: "2.0.0" }) }
  }
  const updateResult = await call("update", { name: "slow-pkg" })
  assert.equal(updateResult.ok, true, "update starts a job")
  for (let i = 0; i < 1000; i++) {
    job = await call("job", { name: "slow-pkg" })
    if (job.state === "done") break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(job.state, "done", "update job settles")
  assert.equal(job.ok, false, "broken update reports failure")
  assert.equal(job.error, "err.loadFailed", "broken update names the load failure")
  const rolledBack = await readFile(configPath, "utf8")
  assert.match(rolledBack, /"slow-pkg@1\.0\.0"/, "failed update restores the old spec")
  assert.doesNotMatch(rolledBack, /"slow-pkg@2\.0\.0"/, "failed update removes the new spec")
  globalThis.fetch = previousFetch

  // Update replaces every copy across both config files when the new version loads.
  await writeFile(configPath, '{\n  "plugins": [\n    "good-pkg@1.0.0"\n  ]\n}\n')
  await writeFile(jsonPath, '{\n  "plugins": [\n    "good-pkg@1.0.0"\n  ]\n}\n')
  runtime = [{ id: "good-pkg", source: { target: "good-pkg@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
  globalThis.fetch = async () => {
    runtime = [{ id: "good-pkg", source: { target: "good-pkg@1.0.0", version: "2.0.0" }, state: { status: "active" } }]
    return { ok: true, status: 200, json: async () => ({ version: "2.0.0" }) }
  }
  const goodStart = await call("update", { name: "good-pkg" })
  assert.equal(goodStart.ok, true, "multi-file update starts a job")
  for (let i = 0; i < 1000; i++) {
    job = await call("job", { name: "good-pkg" })
    if (job.state === "done") break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.deepEqual(job, { state: "done", ok: true, error: null }, "multi-file update succeeds")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, ["good-pkg@2.0.0"], "update replaced the jsonc copy")
  assert.deepEqual(JSON.parse(await readFile(jsonPath, "utf8")).plugins, ["good-pkg@2.0.0"], "update replaced the json copy")
  await rm(jsonPath)
  globalThis.fetch = previousFetch

  // With no runtime entry before the update, an old version appearing instead of the target is a failure.
  await writeFile(configPath, '{\n  "plugins": [\n    "ghost-pkg@1.0.0"\n  ]\n}\n')
  runtime = []
  globalThis.fetch = async () => {
    runtime = [{ id: "ghost-pkg", source: { target: "ghost-pkg@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
    return { ok: true, status: 200, json: async () => ({ version: "2.0.0" }) }
  }
  const ghostStart = await call("update", { name: "ghost-pkg" })
  assert.equal(ghostStart.ok, true, "update of an unloaded plugin starts a job")
  for (let i = 0; i < 1000; i++) {
    job = await call("job", { name: "ghost-pkg" })
    if (job.state === "done") break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.deepEqual(job, { state: "done", ok: false, error: "err.updateFailed" }, "old version is not accepted as the update")
  assert.match(await readFile(configPath, "utf8"), /"ghost-pkg@1\.0\.0"/, "unverified update restores the old config")
  globalThis.fetch = previousFetch

  // A runtime that never confirms the switch is a failure and the config edit is rolled back.
  await writeFile(configPath, '{\n  "plugins": [\n    "slow-switch",\n    "-slow-switch"\n  ]\n}\n')
  runtime = []
  assert.deepEqual(await call("setEnabled", { id: "slow-switch", enabled: true }), { ok: false, error: "err.notConverged" }, "unconfirmed switch times out")
  assert.match(await readFile(configPath, "utf8"), /"-slow-switch"/, "unconfirmed switch restores the disabled line")

  // Exact runtime matching and scope-preserving ids for rows without a runtime match.
  await writeFile(configPath, '{\n  "plugins": ["foo", "@scope/thing", "opencode-foo"]\n}\n')
  runtime = [
    { id: "opencode-foo", source: { target: "opencode-foo" }, state: { status: "active" } },
  ]
  const edge = await call("toggles", {})
  const foo = edge.plugins.find((row) => row.spec === "foo")
  const opencodeFoo = edge.plugins.find((row) => row.spec === "opencode-foo")
  const scoped = edge.plugins.find((row) => row.spec === "@scope/thing")
  assert.ok(foo && opencodeFoo && scoped, "toggles rows for foo, opencode-foo and scoped thing")
  assert.notEqual(foo.id, "opencode-foo", "foo does not match the opencode-foo runtime entry")
  assert.equal(foo.status, "failed", "unloadable foo is reported as failed, not active")
  assert.equal(foo.id, "foo", "unmatched plain spec keeps its name")
  assert.equal(opencodeFoo.id, "opencode-foo", "opencode-foo keeps its exact runtime match")
  assert.equal(opencodeFoo.status, "active", "opencode-foo is active")
  assert.equal(scoped.id, "@scope/thing", "unmatched scoped spec keeps its scope")

  // Toggles reads descriptions from the disk cache only and never starts a catalog request.
  await writeFile(join(cacheDir, ".catalog.json"), JSON.stringify({ v: cacheVersion, at: 1, items: [{ name: "cached-only-plugin", description: "from cache" }], categories: [] }))
  await writeFile(configPath, '{"plugins":["cached-only-plugin"]}\n')
  runtime = [{ id: "cached-only-plugin", source: { target: "cached-only-plugin" }, state: { status: "active" } }]
  globalThis.fetch = async () => {
    throw new Error("toggles must not call the network")
  }
  const fresh = await import(new URL("../src/index.ts?fresh=toggles", import.meta.url).href)
  let freshHandlers
  await fresh.default.setup({
    plugin: { list: async () => runtime },
    skill: { list: async () => [] },
    rpc: { register: async (_def, map) => (freshHandlers = map) },
  })
  const offline = await freshHandlers.toggles({}, { signal: new AbortController().signal, error: () => new Error("unexpected") })
  assert.equal(offline.plugins.find((row) => row.spec === "cached-only-plugin")?.description, "from cache", "toggles uses the cached catalog without fetching")
  globalThis.fetch = previousFetch
  // An older v6 cache has no tuiOnly field but must still render offline, with the flag derived on read.
  const legacyItem = {
    name: "legacy-item",
    title: "Legacy",
    version: "0.1.0",
    owner: "o",
    avatar: null,
    description: "legacy",
    descriptionZh: "",
    stars: 1,
    downloads: 2,
    score: 3,
    category: "tools",
    label: "Tools",
    labelZh: "工具",
    opencode: "v2",
    surfaces: ["tui"],
    health: "ok",
    pushedAt: Date.now(),
    keywords: "opencode-plugin",
  }
  await writeFile(join(cacheDir, ".catalog.json"), JSON.stringify({ v: 6, at: Date.now(), items: [legacyItem], categories: [] }))
  globalThis.fetch = async () => {
    throw new Error("v6 cache must not require the network")
  }
  const legacy = await import(new URL("../src/index.ts?fresh=legacy", import.meta.url).href)
  let legacyHandlers
  await legacy.default.setup({
    plugin: { list: async () => [] },
    skill: { list: async () => [] },
    rpc: { register: async (_def, map) => (legacyHandlers = map) },
  })
  const legacyRows = await legacyHandlers.market({ ...query, opencode: null, limit: 5 }, { signal: new AbortController().signal, error: () => new Error("unexpected") })
  assert.equal(legacyRows.items[0]?.name, "legacy-item", "v6 cache remains readable offline")
  assert.equal(legacyRows.items[0]?.tuiOnly, true, "v6 entries get tuiOnly derived on read")
  globalThis.fetch = previousFetch

  // ---- CLI / TUI surface: TUI filter, npm search for unlisted plugins, and cli.json for TUI-only packages ----
  await writeFile(configPath, '{\n  "plugins": []\n}\n')
  await rm(join(configDir, "cli.json"), { force: true })
  await rm(jsonPath, { force: true })
  runtime = []
  const tuiCatalog = {
    categories: [{ id: "tools", name: "Tools", nameZh: "工具", description: "", descriptionZh: "" }],
    plugins: [
      { name: "tui-side", title: "TUI Side", version: "1.0.0", owner: "o", description: "tui", category: "tools", opencode: "v2", surfaces: ["tui"], health: "ok", updatedAt: new Date().toISOString() },
      { name: "mixed-side", title: "Mixed", version: "1.0.0", owner: "o", description: "mixed", category: "tools", opencode: "v2", surfaces: ["server", "tui"], health: "ok", updatedAt: new Date().toISOString() },
      { name: "server-side", title: "Server", version: "1.0.0", owner: "o", description: "server", category: "tools", opencode: "v2", surfaces: ["server"], health: "ok", updatedAt: new Date().toISOString() },
      { name: "old-tui", title: "Old", version: "1.0.0", owner: "o", description: "old", category: "tools", opencode: "v1", surfaces: ["tui"], health: "ok", updatedAt: new Date().toISOString() },
      { name: "known-plugin", title: "Known", version: "1.0.0", owner: "o", description: "known", category: "tools", opencode: "v2", surfaces: ["server"], health: "ok", updatedAt: new Date().toISOString() },
    ],
  }
  const latest = {
    "unlisted-server": { version: "1.2.3", description: "Server plugin", repository: "github:acme/unlisted-server", exports: { ".": "./src/index.ts", "./tui": "./src/tui.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "unlisted-tui": { version: "2.0.0", description: "TUI only plugin", exports: { "./tui": "./src/tui.ts" }, dependencies: {} },
    "unlisted-noise": { version: "9.9.9", description: "noise" },
    "unlisted-sdk": { version: "1.0.0", description: "SDK wrapper, not a plugin", exports: { ".": "./index.js" }, dependencies: { "@opencode-ai/sdk": "^1.0.0" } },
    "unlisted-text-plugin": { version: "1.0.0", description: "OpenCode plugin using plain host hooks", exports: { ".": "./index.js" }, dependencies: {} },
    "unlisted-bridge": { version: "1.0.0", description: "A bridge to OpenCode", exports: { ".": "./index.js" }, dependencies: {} },
    "server-pkg": { version: "1.0.0", description: "Server plugin", exports: { ".": "./src/index.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "cli-only-pkg": { version: "1.0.0", description: "CLI plugin", exports: { "./tui": "./src/tui.ts" }, dependencies: {} },
    "cli-upd-pkg": { version: "2.0.0", description: "CLI plugin update", exports: { "./tui": "./src/tui.ts" }, dependencies: {} },
    "dual-cli": { version: "2.0.0", description: "CLI plugin that gains a server part", exports: { ".": "./src/index.ts", "./tui": "./src/tui.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "flip-cli": { version: "2.0.0", description: "Server plugin that becomes CLI-only", exports: { "./tui": "./src/tui.ts" }, dependencies: {} },
    "dup-install": { version: "2.0.0", description: "Server plugin update", exports: { ".": "./src/index.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "roll-pkg": { version: "1.0.0", description: "Server plugin", exports: { ".": "./src/index.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "fail-reinstall": { version: "2.0.0", description: "Server plugin", exports: { ".": "./src/index.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "obj-pkg": { version: "2.0.0", description: "Server plugin", exports: { ".": "./src/index.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "obj-up": { version: "2.0.0", description: "Server plugin", exports: { ".": "./src/index.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
    "flip-obj": { version: "2.0.0", description: "Becomes CLI-only", exports: { "./tui": "./src/tui.ts" }, dependencies: {} },
    "flip-inst": { version: "2.0.0", description: "CLI-only install", exports: { "./tui": "./src/tui.ts" }, dependencies: {} },
    "target-pkg": { version: "1.0.0", description: "Server plugin", exports: { ".": "./src/index.ts" }, dependencies: { "@opencode/plugin": "^2.6.6" } },
  }
  let lastSearch = ""
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href.includes("/api/v1/catalog")) return { ok: true, status: 200, json: async () => structuredClone(tuiCatalog) }
    if (href.includes("api.github.com/repos/")) {
      return { ok: true, status: 200, json: async () => ({ stargazers_count: href.endsWith("/acme/unlisted-server") ? 42 : 7 }) }
    }
    if (href.includes("/-/v1/search")) {
      lastSearch = href
      return {
        ok: true,
        status: 200,
        json: async () => ({
          objects: [
            { package: { name: "known-plugin", version: "1.0.0", description: "in catalog" }, downloads: { monthly: 50000 } },
            { package: { name: "unlisted-tui", version: "2.0.0", description: "tui desc" }, downloads: { monthly: 100 } },
            { package: { name: "unlisted-noise", version: "9.9.9", description: "noise" }, downloads: { monthly: 50000 } },
            { package: { name: "unlisted-sdk", version: "1.0.0", description: "sdk desc" }, downloads: { monthly: 50000 } },
            { package: { name: "unlisted-text-plugin", version: "1.0.0", description: "text plugin desc" }, downloads: { monthly: 500 } },
            { package: { name: "unlisted-bridge", version: "1.0.0", description: "bridge desc" }, downloads: { monthly: 5000 } },
            { package: { name: "unlisted-server", version: "1.2.3", description: "npm desc" }, downloads: { monthly: 900 } },
          ],
        }),
      }
    }
    const name = decodeURIComponent(href.split("registry.npmjs.org/")[1]?.replace(/\/latest$/, "") ?? "")
    if (name === "server-pkg") {
      runtime = [{ id: "server-pkg", source: { target: "server-pkg@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
    }
    if (name === "dup-install") {
      runtime = [{ id: "dup-install", source: { target: "dup-install@2.0.0", version: "2.0.0" }, state: { status: "active" } }]
    }
    if (name === "obj-pkg" || name === "obj-up") {
      runtime = [{ id: name, source: { target: `${name}@2.0.0`, version: "2.0.0" }, state: { status: "active" } }]
    }
    if (name === "fail-reinstall") {
      runtime = [{ id: "fail-reinstall", source: { target: "fail-reinstall@2.0.0", version: "2.0.0" }, state: { status: "error", error: "boom" } }]
    }
    if (name === "target-pkg") {
      runtime = [{ id: "target-pkg", source: { target: "target-pkg@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
    }
    return { ok: true, status: 200, json: async () => structuredClone(latest[name] ?? {}) }
  }
  const poll = async (name, tries = 500) => {
    let result
    for (let i = 0; i < tries; i++) {
      result = await call("job", { name })
      if (result.state === "done") break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return result
  }

  const tuiRows = await call("market", { ...query, opencode: "tui", refresh: true, limit: 50 })
  assert.deepEqual(tuiRows.items.map((item) => item.name).sort(), ["mixed-side", "tui-side"], "tui filter keeps only CLI-capable plugins")
  assert.equal(tuiRows.counts.host.tui, 2, "host.tui count matches the CLI-compatible filter")

  const found = await call("npmSearch", { query: "memory", limit: 10, offset: 0 })
  assert.ok(decodeURIComponent(lastSearch).includes("memory opencode plugin"), "npm search uses full text instead of a keyword all unlisted packages lack")
  assert.deepEqual(
    found.items.map((item) => item.name),
    ["unlisted-server", "unlisted-text-plugin", "unlisted-tui"],
    "npm search drops catalog entries, SDK-only packages, bridges and noise while keeping text-declared plugins",
  )
  const hitOf = (name) => found.items.find((item) => item.name === name)
  const serverHit = hitOf("unlisted-server")
  const tuiHit = hitOf("unlisted-tui")
  const textHit = hitOf("unlisted-text-plugin")
  assert.ok(serverHit && tuiHit && textHit)
  assert.equal(serverHit.downloads, 900, "npm search carries monthly downloads")
  assert.equal(serverHit.stars, 42, "npm search carries GitHub stars")
  assert.equal(tuiHit.downloads, 100, "second hit keeps its downloads")
  assert.equal(tuiHit.stars, 0, "no repository means no stars")
  assert.equal(serverHit.version, "1.2.3", "npm search reports the latest version")
  assert.equal(serverHit.repo, "https://github.com/acme/unlisted-server", "npm search normalizes the repository URL")
  assert.equal(serverHit.tuiOnly, false, "npm search classifies a server-capable package")
  assert.equal(serverHit.installed, false, "npm search reports not installed")
  assert.equal(tuiHit.tuiOnly, true, "npm search classifies a TUI-only package")
  assert.equal(tuiHit.description, "TUI only plugin", "npm search uses the package description")
  assert.equal(textHit.description, "OpenCode plugin using plain host hooks", "plugin wording without an OpenCode dependency is accepted")
  assert.equal(found.total, 3, "npm search reports the total before slicing")
  const foundSecond = await call("npmSearch", { query: "memory", limit: 1, offset: 1 })
  assert.deepEqual(foundSecond.items.map((item) => item.name), ["unlisted-text-plugin"], "npm search slices by offset")
  assert.equal(foundSecond.total, 3, "npm search keeps the same total on later pages")
  const foundLast = await call("npmSearch", { query: "memory", limit: 1, offset: 2 })
  assert.deepEqual(foundLast.items.map((item) => item.name), ["unlisted-tui"], "npm search returns the last page")
  const foundPast = await call("npmSearch", { query: "memory", limit: 10, offset: 10 })
  assert.deepEqual(foundPast.items, [], "npm search past the end returns an empty page")
  assert.equal(foundPast.total, 3, "past-the-end page keeps the total")

  // A regular package still installs into opencode.jsonc and must load in the server runtime.
  let started = await call("install", { name: "server-pkg" })
  assert.equal(started.ok, true, "server install starts a job")
  let done = await poll("server-pkg")
  assert.deepEqual(done, { state: "done", ok: true, error: null }, "server install succeeds when the runtime loads it")
  assert.match(await readFile(configPath, "utf8"), /"server-pkg@1\.0\.0"/, "server install wrote opencode.jsonc")
  assert.equal(await readFile(join(configDir, "cli.json"), "utf8").catch(() => null), null, "server install does not create cli.json")

  // A CLI-only package writes cli.json instead; the server never loads it, so no runtime wait is required.
  started = await call("install", { name: "cli-only-pkg" })
  assert.equal(started.ok, true, "CLI-only install starts a job")
  done = await poll("cli-only-pkg")
  assert.deepEqual(done, { state: "done", ok: true, error: null, restart: true }, "CLI-only install reports that the terminal must restart")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, ["cli-only-pkg@1.0.0"], "CLI-only install wrote cli.json")
  assert.doesNotMatch(await readFile(configPath, "utf8"), /cli-only-pkg/, "CLI-only install leaves opencode.jsonc alone")

  // CLI-only entries show up as installed, report updates from their pinned version, and update/uninstall in cli.json.
  await writeFile(join(configDir, "cli.json"), JSON.stringify({ plugins: ["cli-only-pkg@1.0.0", "cli-upd-pkg@1.0.0"] }) + "\n")
  const listed = await call("updates", {})
  const cliUpdate = listed.items.find((item) => item.name === "cli-upd-pkg")
  assert.equal(cliUpdate?.current, "1.0.0", "CLI-only updates read the installed version from the pinned spec")
  assert.equal(cliUpdate?.latest, "2.0.0", "CLI-only updates compare with npm")
  assert.equal(cliUpdate?.pending, true, "CLI-only updates flag a newer version")

  started = await call("update", { name: "cli-upd-pkg" })
  assert.equal(started.ok, true, "CLI-only update starts a job")
  done = await poll("cli-upd-pkg")
  assert.deepEqual(done, { state: "done", ok: true, error: null, restart: true }, "CLI-only update succeeds without a server runtime")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, ["cli-only-pkg@1.0.0", "cli-upd-pkg@2.0.0"], "CLI-only update rewrote the pinned spec in cli.json")

  assert.deepEqual(await call("uninstall", { name: "cli-upd-pkg" }), { ok: true, error: null }, "uninstall removes a CLI-only plugin")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, ["cli-only-pkg@1.0.0"], "uninstall edited cli.json")

  // Re-installing a newer version replaces the old pin instead of leaving two copies in cli.json.
  await writeFile(join(configDir, "cli.json"), JSON.stringify({ plugins: ["cli-only-pkg@0.9.0"] }) + "\n")
  started = await call("install", { name: "cli-only-pkg" })
  assert.equal(started.ok, true, "reinstall of a CLI-only plugin starts a job")
  done = await poll("cli-only-pkg")
  assert.deepEqual(done, { state: "done", ok: true, error: null, restart: true }, "reinstall succeeds")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, ["cli-only-pkg@1.0.0"], "reinstall replaced the older pin")
  // The same holds for a normal plugin in opencode.jsonc.
  await writeFile(configPath, '{\n  "plugins": [\n    "dup-install@1.0.0"\n  ]\n}\n')
  started = await call("install", { name: "dup-install" })
  assert.equal(started.ok, true, "server reinstall starts a job")
  done = await poll("dup-install")
  assert.deepEqual(done, { state: "done", ok: true, error: null }, "server reinstall succeeds")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, ["dup-install@2.0.0"], "server reinstall replaced the older pin")
  await writeFile(configPath, '{\n  "plugins": []\n}\n')

  // A plugin listed in cli.json stays there even when its new version also gains a server export.
  await writeFile(join(configDir, "cli.json"), JSON.stringify({ plugins: ["dual-cli@1.0.0"] }) + "\n")
  started = await call("update", { name: "dual-cli" })
  assert.equal(started.ok, true, "dual-export CLI update starts a job")
  done = await poll("dual-cli")
  assert.deepEqual(done, { state: "done", ok: true, error: null, restart: true }, "CLI entry updates without server runtime verification")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, ["dual-cli@2.0.0"], "CLI entry stays in cli.json")

  // A server plugin whose new version is CLI-only moves to cli.json instead of staying unloadable in opencode.jsonc.
  await writeFile(configPath, '{\n  "plugins": [\n    "flip-cli@1.0.0"\n  ]\n}\n')
  runtime = [{ id: "flip-cli", source: { target: "flip-cli@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
  started = await call("update", { name: "flip-cli" })
  assert.equal(started.ok, true, "server-to-CLI update starts a job")
  done = await poll("flip-cli")
  assert.deepEqual(done, { state: "done", ok: true, error: null, restart: true }, "server-to-CLI update succeeds")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [], "server config no longer lists the CLI-only version")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, ["dual-cli@2.0.0", "flip-cli@2.0.0"], "CLI-only version moved to cli.json")

  // A failed target write leaves every config untouched, including the old pin in cli.json.
  await writeFile(configPath, '{"theme":"dark"}\n')
  await writeFile(join(configDir, "cli.json"), JSON.stringify({ plugins: ["roll-pkg@0.9.0"] }) + "\n")
  started = await call("install", { name: "roll-pkg" })
  assert.equal(started.ok, true, "install with a malformed target starts a job")
  done = await poll("roll-pkg")
  assert.equal(done.ok, false, "install fails when the target cannot be written")
  assert.equal(done.error, "err.configNoPlugins", "install reports the malformed config")
  assert.equal(await readFile(configPath, "utf8"), '{"theme":"dark"}\n', "malformed config is untouched")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, ["roll-pkg@0.9.0"], "old pin in cli.json survives a failed install")

  // A server plugin whose new version fails to load is rolled back to the old pin.
  await writeFile(configPath, '{\n  "plugins": [\n    "fail-reinstall@1.0.0"\n  ]\n}\n')
  runtime = [{ id: "fail-reinstall", source: { target: "fail-reinstall@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
  started = await call("install", { name: "fail-reinstall" })
  assert.equal(started.ok, true, "reinstall that will fail starts a job")
  done = await poll("fail-reinstall")
  assert.deepEqual(done, { state: "done", ok: false, error: "err.loadFailed" }, "reinstall reports the load failure")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, ["fail-reinstall@1.0.0"], "failed reinstall restores the old pin")

  // Object-form entries ({ package, options }) are installed, updated and uninstalled without losing options.
  const objectConfig = (spec) => JSON.stringify({ plugins: [{ package: spec, options: { x: 1 } }] }, null, 2) + "\n"
  await writeFile(configPath, objectConfig("obj-pkg@1.0.0"))
  runtime = []
  started = await call("install", { name: "obj-pkg" })
  assert.equal(started.ok, true, "object-form reinstall starts a job")
  done = await poll("obj-pkg")
  assert.deepEqual(done, { state: "done", ok: true, error: null }, "object-form reinstall succeeds")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [{ package: "obj-pkg@2.0.0", options: { x: 1 } }], "object-form reinstall keeps options and updates the pin")

  await writeFile(configPath, objectConfig("obj-up@1.0.0"))
  runtime = [{ id: "obj-up", source: { target: "obj-up@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
  started = await call("update", { name: "obj-up" })
  assert.equal(started.ok, true, "object-form update starts a job")
  done = await poll("obj-up")
  assert.deepEqual(done, { state: "done", ok: true, error: null }, "object-form update succeeds")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [{ package: "obj-up@2.0.0", options: { x: 1 } }], "object-form update keeps options")

  runtime = []
  assert.deepEqual(await call("uninstall", { name: "obj-up" }), { ok: true, error: null }, "uninstall removes an object-form entry")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [], "object-form entry is gone")

  // Moving an object-form plugin between config files keeps its options.
  await writeFile(configPath, objectConfig("flip-obj@1.0.0"))
  await writeFile(join(configDir, "cli.json"), JSON.stringify({ plugins: [] }) + "\n")
  runtime = [{ id: "flip-obj", source: { target: "flip-obj@1.0.0", version: "1.0.0" }, state: { status: "active" } }]
  started = await call("update", { name: "flip-obj" })
  assert.equal(started.ok, true, "object-form migration starts a job")
  done = await poll("flip-obj")
  assert.deepEqual(done, { state: "done", ok: true, error: null, restart: true }, "object-form migration succeeds")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [], "migrated object entry left the server config")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, [{ package: "flip-obj@2.0.0", options: { x: 1 } }], "migrated object entry keeps options in cli.json")

  await writeFile(configPath, objectConfig("flip-inst@1.0.0"))
  await writeFile(join(configDir, "cli.json"), JSON.stringify({ plugins: [] }) + "\n")
  runtime = []
  started = await call("install", { name: "flip-inst" })
  assert.equal(started.ok, true, "object-form install into cli.json starts a job")
  done = await poll("flip-inst")
  assert.deepEqual(done, { state: "done", ok: true, error: null, restart: true }, "object-form install into cli.json succeeds")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [], "moved object entry left opencode.jsonc")
  assert.deepEqual(JSON.parse(await readFile(join(configDir, "cli.json"), "utf8")).plugins, [{ package: "flip-inst@2.0.0", options: { x: 1 } }], "install into cli.json carries the options")

  // Toggle-dialog removal (removeSpec) also handles object-form entries.
  await writeFile(configPath, objectConfig("obj-rm@1.0.0"))
  runtime = []
  assert.deepEqual(await call("removeSpec", { spec: "obj-rm@1.0.0", id: "obj-rm" }), { ok: true, error: null }, "removeSpec removes an object-form entry")
  assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).plugins, [], "object-form entry removed through removeSpec")

  // A malformed jsonc file must not hide a valid empty plugins array in opencode.json.
  await writeFile(configPath, '{"theme":"dark"}\n')
  await writeFile(jsonPath, '{"plugins":[]}\n')
  runtime = []
  started = await call("install", { name: "target-pkg" })
  assert.equal(started.ok, true, "install with a valid second file starts a job")
  done = await poll("target-pkg")
  assert.deepEqual(done, { state: "done", ok: true, error: null }, "install picks the file that has a plugins array")
  assert.equal(await readFile(configPath, "utf8"), '{"theme":"dark"}\n', "malformed jsonc file is untouched")
  assert.deepEqual(JSON.parse(await readFile(jsonPath, "utf8")).plugins, ["target-pkg@1.0.0"], "valid empty array in opencode.json receives the plugin")
  await rm(jsonPath)

  const installedNow = await call("npmSearch", { query: "tui", limit: 10, offset: 0 })
  assert.equal(installedNow.items.find((item) => item.name === "unlisted-tui")?.installed, false, "npm search keeps unlisted packages separate")

  // The Installed view is the configured inventory: catalog entries plus installed npm packages OpenDock does not list.
  await rm(join(configDir, "cli.json"), { force: true })
  await writeFile(configPath, '{"plugins":["known-plugin@1.0.0","unlisted-installed@2.0.0","/tmp/local-plugin"]}\n')
  runtime = [
    { id: "known-plugin", source: { target: "known-plugin@1.0.0", version: "1.0.0" }, state: { status: "active" } },
    { id: "unlisted-installed", source: { target: "unlisted-installed@2.0.0", version: "2.0.0" }, state: { status: "active" } },
    { id: "/tmp/local-plugin", source: { path: "/tmp/local-plugin" }, state: { status: "active" } },
  ]
  const installedView = await call("market", { ...query, installed: true, opencode: "v2" })
  assert.deepEqual(
    installedView.items.map((item) => ({ name: item.name, offCatalog: item.offCatalog === true, installed: item.installed, version: item.version })),
    [
      { name: "known-plugin", offCatalog: false, installed: true, version: "1.0.0" },
      { name: "unlisted-installed", offCatalog: true, installed: true, version: "2.0.0" },
    ],
    "installed view includes configured npm packages absent from the catalog, with runtime versions, and skips local paths",
  )
  const installedSearch = await call("market", { ...query, installed: true, query: "unlisted" })
  assert.deepEqual(installedSearch.items.map((item) => item.name), ["unlisted-installed"], "search covers off-catalog installed packages")
  await writeFile(configPath, '{"plugins":[]}\n')
  runtime = []

  // Display previews: rank README content images (screenshots/demos over banners and charts); no fallback card.
  const previewFetches = []
  const textResponse = (text) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "text/plain" }), text: async () => text })
  const imageHead = (type = "image/png", length = "5000") => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": type, "content-length": length }),
  })
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    previewFetches.push(`${init.method || "GET"} ${href}`)
    if (href.includes("registry.npmjs.org/preview-ok/latest")) {
      return { ok: true, status: 200, json: async () => ({ version: "1.0.0", repository: "github:acme/preview-ok" }) }
    }
    if (href.includes("registry.npmjs.org/preview-fallback/latest")) {
      return { ok: true, status: 200, json: async () => ({ version: "1.0.0", repository: "acme/preview-fallback" }) }
    }
    if (href.includes("registry.npmjs.org/preview-none/latest")) {
      return { ok: true, status: 200, json: async () => ({ version: "1.0.0", description: "no repository" }) }
    }
    if (href === "https://raw.githubusercontent.com/acme/preview-ok/HEAD/README.md") {
      return textResponse("![Logo](assets/logo.png)\n![Badge](https://img.shields.io/npm/v/x)\n![Demo](assets/demo.png)\n<img src=\"assets/other.png\" alt=\"Settings screenshot\">")
    }
    if (href === "https://raw.githubusercontent.com/acme/preview-fallback/HEAD/README.md") {
      return textResponse("# No screenshots\n![Banner](assets/banner.png)\n## Benchmarks\n![Chart](assets/chart.png)")
    }
    if (href === "https://raw.githubusercontent.com/acme/preview-fallback/HEAD/readme.md") return { ok: false, status: 404, headers: new Headers() }
    if (href === "https://raw.githubusercontent.com/acme/preview-ok/HEAD/assets/demo.png" && init.method === "HEAD") return imageHead()
    if (href === "https://raw.githubusercontent.com/acme/preview-ok/HEAD/assets/other.png" && init.method === "HEAD") return imageHead()
    if (href === "https://opengraph.githubassets.com/1/acme/preview-fallback" && init.method === "HEAD") return imageHead()
    if (init.method === "HEAD") return { ok: false, status: 404, headers: new Headers() }
    return { ok: false, status: 404, headers: new Headers() }
  }
  const previewResults = await call("previews", { names: ["preview-ok", "preview-fallback", "preview-none", "bad name!", "preview-ok"] })
  assert.deepEqual(
    previewResults.items,
    [
      {
        name: "preview-ok",
        images: [
          "https://raw.githubusercontent.com/acme/preview-ok/HEAD/assets/demo.png",
          "https://raw.githubusercontent.com/acme/preview-ok/HEAD/assets/other.png",
        ],
      },
      { name: "preview-fallback", images: [] },
      { name: "preview-none", images: [] },
    ],
    "previews rank README content images, return up to six, and return no candidates when there is none",
  )
  assert.ok(
    !previewFetches.some((line) => line.includes("opengraph.githubassets.com")),
    "packages without a README image do not fall back to an auto-generated social card",
  )
  assert.ok(!previewFetches.some((line) => line.startsWith("HEAD ")), "preview discovery reads the README without probing every image")
  const previewFetchesAfter = previewFetches.length
  const cachedPreview = await call("previews", { names: ["preview-ok"] })
  assert.deepEqual(cachedPreview.items[0].images, [
    "https://raw.githubusercontent.com/acme/preview-ok/HEAD/assets/demo.png",
    "https://raw.githubusercontent.com/acme/preview-ok/HEAD/assets/other.png",
  ], "preview cache returns the image candidates")
  assert.equal(previewFetches.length, previewFetchesAfter, "cached previews do not fetch again")
  globalThis.fetch = previousFetch
  console.log("rpc contract checks passed")
} finally {
  globalThis.fetch = previousFetch
  if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = previousXdg
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  await rm(root, { recursive: true, force: true })
}
