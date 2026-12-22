import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Every RPC handler must return a Promise: the 2.6 plugin runtime calls .then on the handler result.
// This drives each handler through the real plugin setup against a throwaway config directory and catalog cache.
const root = await mkdtemp(join(tmpdir(), "opencode-market-rpc-"))
const previousXdg = process.env.XDG_CONFIG_HOME
const previousFetch = globalThis.fetch
try {
  process.env.XDG_CONFIG_HOME = join(root, "xdg")
  const configDir = join(root, "xdg", "opencode")
  await mkdir(configDir, { recursive: true })
  const configPath = join(configDir, "opencode.jsonc")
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
  console.log("rpc contract checks passed")
} finally {
  globalThis.fetch = previousFetch
  if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = previousXdg
  await rm(root, { recursive: true, force: true })
}
