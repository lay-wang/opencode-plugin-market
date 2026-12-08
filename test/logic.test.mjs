import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { addEntry, localSpec, newer, pluginsOf, removeEntry, samePackage, search } from "../src/logic.ts"

const cases = [
  ["newer: a patch ahead", newer("0.49.45", "0.49.42"), true],
  ["newer: equal", newer("5.3.3", "5.3.3"), false],
  ["newer: behind", newer("1.0.0", "1.0.1"), false],
  ["newer: minor ahead", newer("0.2.1", "0.1.0"), true],
  ["newer: numeric not lexical", newer("5.10.0", "5.9.9"), true],
  ["newer: pre-release is not ahead", newer("0.0.0-stage", "0.1.0"), false],
  ["samePackage: identical", samePackage("opencode-tavily", "opencode-tavily"), true],
  ["samePackage: prefix dropped, same scope", samePackage("@cortexkit/opencode-magic-context", "@cortexkit/magic-context"), true],
  ["samePackage: other scope", samePackage("@prevalentware/opencode-goal-plugin", "opencode-goal-plugin"), false],
  ["samePackage: other owner, same tail", samePackage("opencode-tavily", "@other/tavily"), false],
  ["localSpec: absolute dir", localSpec("/Users/x/plugin"), true],
  ["localSpec: npm name", localSpec("@scope/name"), false],
  ["localSpec: git url", localSpec("git+https://github.com/x/y"), true],
]

for (const [name, got, want] of cases) assert.equal(got, want, name)
console.log(`${cases.length} checks passed`)

const catalog = [
  { name: "opencode-plugin-market", title: "Market", description: "OpenCode 桌面应用的插件市场：搜索、安装、移除插件", keywords: "opencode-plugin marketplace", label: "工具与命令" },
  { name: "opencode-toggle-thing", title: "Toggle", description: "开关插件", keywords: "opencode-plugin toggle", label: "工具与命令" },
  { name: "@aria/marketplace", title: "Aria Marketplace", description: "a theme", keywords: "marketplace theme", label: "界面与主题" },
]
const first = (query) => search(catalog, query)[0]?.name

// The reasons a substring test was not enough: word order, an extra space, a typo, and a category name.
assert.equal(first("插件市场"), "opencode-plugin-market", "search: exact Chinese")
assert.equal(first("插件 市场"), "opencode-plugin-market", "search: extra space")
assert.equal(first("插件商场"), "opencode-plugin-market", "search: one wrong character")
assert.equal(first("工具与命令"), "opencode-plugin-market", "search: category label")
assert.equal(first("市场"), "opencode-plugin-market", "search: shorter than the description")
// Relevance order, not the catalog's own order: the title hit wins over a keyword-only hit.
assert.equal(first("marketplace"), "@aria/marketplace", "search: name outranks keywords")
assert.equal(first("toggle"), "opencode-toggle-thing", "search: finds the only match")
assert.deepEqual(search(catalog, "zzzz"), [], "search: garbage matches nothing")
assert.ok(search(catalog, "插件市场").every((item) => "label" in item), "search: index field is kept")
console.log("search: fuzzy, ranking and label checks passed")

// OpenDock discovers plugins by this keyword and keeps only the first 8 keywords, so both rules are load-bearing.
const { keywords } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
assert.ok(keywords.includes("opencode-plugin"), "opencode-plugin keyword is how OpenDock finds the package")
assert.ok(keywords.length <= 8, `OpenDock drops keywords after the 8th, found ${keywords.length}`)
console.log("keywords: discovery + cap checks passed")

// Switching a plugin off rewrites the user's config, so the edits are checked against the formats people actually write.
const multi = `{
  // a comment with "quotes" and a url https://x.dev/a
  "plugins": [
    "opencode-seatbelt",
    "@scope/thing@latest"
  ],
  "model": "x"
}
`
const added = addEntry(multi, "-thing")
assert.deepEqual(pluginsOf(added), ["opencode-seatbelt", "@scope/thing@latest", "-thing"], "add: appended last, after its package")
assert.match(added, /"plugins": \[\n {4}"opencode-seatbelt",/, "add: existing indentation kept")
assert.match(added, /a url https:\/\/x\.dev\/a/, "add: comments untouched")
assert.equal(removeEntry(added, "-thing"), multi, "remove: restores the file byte for byte")

const inline = `{"plugins": ["a", "b"], "theme": "dark"}`
assert.equal(addEntry(inline, "-b"), `{"plugins": ["a", "b", "-b"], "theme": "dark"}`, "add: one-line array stays one line")
assert.equal(removeEntry(`{"plugins": ["a", "b", "-b"]}`, "-b"), `{"plugins": ["a", "b"]}`, "remove: one-line trailing entry")

// Dropping the last element must not leave the previous line's comma in front of `]`.
assert.equal(
  removeEntry(`{\n  "plugins": [\n    "a",\n    "b"\n  ]\n}\n`, "b"),
  `{\n  "plugins": [\n    "a"\n  ]\n}\n`,
  "remove: last element takes its line and the dangling comma",
)
assert.equal(removeEntry(multi, "-absent"), multi, "remove: an absent entry changes nothing")
assert.throws(() => addEntry(`{"theme": "dark"}`, "-x"), /plugins/, "add: no plugins array is an error, not a silent write")
console.log("config: plugin switch edits round-trip")

