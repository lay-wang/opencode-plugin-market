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
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => structuredClone(catalog) })
  const refreshed = await call("market", { ...query, refresh: true })
  assert.deepEqual(
    refreshed.items.map((item) => item.name),
    ["demo-plugin"],
    "refresh skips the cached catalog and fetches immediately",
  )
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
  for (let i = 0; i < 200; i++) {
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
  for (let i = 0; i < 200; i++) {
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
  for (let i = 0; i < 200; i++) {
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
  console.log("rpc contract checks passed")
} finally {
  globalThis.fetch = previousFetch
  if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = previousXdg
  if (previousHome === undefined) delete process.env.HOME
  else process.env.HOME = previousHome
  await rm(root, { recursive: true, force: true })
}
