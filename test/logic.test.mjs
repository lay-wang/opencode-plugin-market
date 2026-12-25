import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { addEntry, cacheSlot, entrySpec, localSpec, matches, newer, pairDisabled, pluginsElements, pluginsOf, rankReadmeImages, readmeImageCandidates, removeEntry, removePluginEntries, retargetPluginEntries, samePackage, search, sortRows, tuiOnlyExports } from "../src/logic.ts"

const cases = [
  ["newer: a patch ahead", newer("0.49.45", "0.49.42"), true],
  ["newer: equal", newer("5.3.3", "5.3.3"), false],
  ["newer: behind", newer("1.0.0", "1.0.1"), false],
  ["newer: minor ahead", newer("0.2.1", "0.1.0"), true],
  ["newer: numeric not lexical", newer("5.10.0", "5.9.9"), true],
  ["newer: pre-release is older than its release", newer("0.0.0-stage", "0.1.0"), false],
  ["newer: release beats its pre-release", newer("1.0.0", "1.0.0-beta.1"), true],
  ["newer: pre-release does not beat release", newer("1.0.0-beta.1", "1.0.0"), false],
  ["newer: newer pre-release", newer("1.0.0-beta.2", "1.0.0-beta.1"), true],
  ["newer: older pre-release", newer("1.0.0-beta.1", "1.0.0-beta.2"), false],
  ["newer: alpha before beta", newer("1.0.0-beta.1", "1.0.0-alpha.9"), true],
  ["newer: build metadata ignored", newer("1.0.0+build2", "1.0.0"), false],
  ["samePackage: identical", samePackage("opencode-tavily", "opencode-tavily"), true],
  ["samePackage: prefix is a different package", samePackage("@cortexkit/opencode-magic-context", "@cortexkit/magic-context"), false],
  ["samePackage: opencode- prefix collision is distinct", samePackage("foo", "opencode-foo"), false],
  ["samePackage: other scope", samePackage("@prevalentware/opencode-goal-plugin", "opencode-goal-plugin"), false],
  ["samePackage: other owner, same tail", samePackage("opencode-tavily", "@other/tavily"), false],
  ["localSpec: absolute dir", localSpec("/Users/x/plugin"), true],
  ["localSpec: npm name", localSpec("@scope/name"), false],
  ["localSpec: git url", localSpec("git+https://github.com/x/y"), true],
]

for (const [name, got, want] of cases) assert.equal(got, want, name)
console.log(`${cases.length} checks passed`)

const catalog = [
  { name: "opencode-plugin-market", title: "Market", description: "Plugin marketplace: search, install and remove plugins", descriptionZh: "OpenCode 桌面应用的插件市场：搜索、安装、移除插件", keywords: "opencode-plugin marketplace", label: "Tools & Commands", labelZh: "工具与命令" },
  { name: "opencode-toggle-thing", title: "Toggle", description: "turn plugins on and off", descriptionZh: "开关插件", keywords: "opencode-plugin toggle", label: "Tools & Commands", labelZh: "工具与命令" },
  { name: "@aria/marketplace", title: "Aria Marketplace", description: "a theme", descriptionZh: "一个主题", keywords: "marketplace theme", label: "Interface & Themes", labelZh: "界面与主题" },
]
const first = (query) => search(catalog, query)[0]?.name

// The reasons a substring test was not enough: word order, an extra space, a typo, and a category name.
assert.equal(first("插件市场"), "opencode-plugin-market", "search: exact Chinese")
assert.equal(first("插件 市场"), "opencode-plugin-market", "search: extra space")
assert.equal(first("插件商场"), "opencode-plugin-market", "search: one wrong character")
assert.equal(first("工具与命令"), "opencode-plugin-market", "search: Chinese category label")
assert.equal(first("Tools & Commands"), "opencode-plugin-market", "search: English label")
assert.equal(first("marketplace"), "@aria/marketplace", "search: name outranks keywords")
assert.equal(first("turn plugins on and off"), "opencode-toggle-thing", "search: English description")
assert.deepEqual(search(catalog, "zzzz"), [], "search: garbage matches nothing")

// Quality breaks relevance ties, and short queries do not trigger fuzzy noise.
const quality = (name, title, extra = {}) => ({
  name,
  title,
  description: "",
  descriptionZh: "",
  keywords: "",
  label: "",
  labelZh: "",
  ...extra,
})
const ranked = [
  quality("@tavily/opencode-plugin", "@tavily/opencode-plugin", { stars: 504, downloads: 3870 }),
  quality("@joe-broadhead/opencode-tavily", "Tavily", { stars: 1, downloads: 628 }),
  quality("opencode-browser", "Browser", { stars: 124, downloads: 1319 }),
  quality("opencode-browser-weak", "Browser Weak", { stars: 7, downloads: 2538 }),
  quality("com.example.notifier", "Notifier", { descriptionZh: "发送系统通知", stars: 874, downloads: 28855 }),
  quality("com.example.tiny-notify", "Tiny Notify", { descriptionZh: "轻量通知", stars: 0, downloads: 10 }),
]
assert.equal(search(ranked, "tavily")[0].name, "@tavily/opencode-plugin", "search: quality breaks a name-match tie")
assert.equal(search(ranked, "browser")[0].name, "opencode-browser", "search: higher-quality browser wins")
assert.equal(search(ranked, "通知")[0].name, "com.example.notifier", "search: popularity lifts a description match")
const short = [
  quality("opencode-git", "Git", { description: "git tools" }),
  quality("opencode-digit", "Digit", { description: "digital tools" }),
]
assert.deepEqual(search(short, "git").map((item) => item.name), ["opencode-git"], "search: short query skips fuzzy noise")
assert.deepEqual(search(catalog, "gi"), [], "search: two-letter query does not fall back to fuzzy matching")
const manyTypo = Array.from({ length: 30 }, (_, index) =>
  quality(`opencode-memory-${index}`, `Memory ${index}`, { description: "memory plugin" }),
)
assert.equal(search(manyTypo, "memori").length, 20, "search: fuzzy fallback is capped at 20 results")
console.log("search: fuzzy, ranking, label and language checks passed")

// The sort the page offers, and the windows behind the time filter.
const rows = [
  { name: "a", score: 9, downloads: 10, stars: 1, pushedAt: 300 },
  { name: "b", score: 7, downloads: 30, stars: 5, pushedAt: 100 },
  { name: "c", score: 8, downloads: 20, stars: 3, pushedAt: 200 },
]
assert.deepEqual(sortRows(rows, "score", "desc").map((row) => row.name), ["a", "c", "b"], "sort: score desc")
assert.deepEqual(sortRows(rows, "downloads", "asc").map((row) => row.name), ["a", "c", "b"], "sort: downloads asc")
assert.deepEqual(sortRows(rows, "stars", "desc").map((row) => row.name), ["b", "c", "a"], "sort: stars desc")
assert.deepEqual(sortRows(rows, "recent", "desc").map((row) => row.name), ["a", "c", "b"], "sort: recent desc")
assert.deepEqual(rows.map((row) => row.name), ["a", "b", "c"], "sort: the input is not reordered")

const now = Date.parse("2026-12-08T12:00:00Z")
const base = { category: "tools", health: "ok", opencode: "v2", surfaces: ["server"], stars: 50 }
const filter = { category: null, health: null, opencode: null, days: null, minStars: null, hidden: [], only: null }
const fresh = { ...base, name: "fresh", pushedAt: now - 3_600_000 }
const stale = { ...base, name: "stale", pushedAt: now - 200 * 86_400_000 }
assert.equal(matches(fresh, { ...filter, days: 1 }, now), true, "filter: inside the window")
assert.equal(matches(stale, { ...filter, days: 90 }, now), false, "filter: outside the window")
assert.equal(matches(stale, filter, now), true, "filter: no window keeps everything")
assert.equal(matches(fresh, { ...filter, hidden: ["fresh"] }, now), false, "filter: hidden plugins are gone")
assert.equal(matches(fresh, { ...filter, only: ["other"] }, now), false, "filter: the saved list is a whitelist")
assert.equal(matches(fresh, { ...filter, only: ["fresh"] }, now), true, "filter: a saved plugin stays")
assert.equal(matches(fresh, { ...filter, opencode: "v2" }, now), true, "filter: v2 runs here")
assert.equal(matches({ ...fresh, opencode: "v1" }, { ...filter, opencode: "v2" }, now), false, "filter: v1 is not compatible")
assert.equal(matches({ ...fresh, opencode: "both" }, { ...filter, opencode: "v2" }, now), true, "filter: both is compatible")
// A TUI-only sidebar declares v2 and still has nothing the desktop app can render.
assert.equal(matches({ ...fresh, surfaces: ["tui"] }, { ...filter, opencode: "v2" }, now), false, "filter: TUI-only is not compatible")
assert.equal(matches({ ...fresh, surfaces: ["server", "tui"] }, { ...filter, opencode: "v2" }, now), true, "filter: server and TUI is compatible")
assert.equal(matches({ ...fresh, surfaces: ["gui"] }, { ...filter, opencode: "v2" }, now), true, "filter: a GUI extension is compatible")
assert.equal(matches({ ...fresh, surfaces: [] }, { ...filter, opencode: "v2" }, now), false, "filter: no declared surface is not compatible")
assert.equal(matches({ ...fresh, surfaces: ["tui"] }, { ...filter, opencode: "tui" }, now), true, "filter: TUI-only runs in the CLI")
assert.equal(matches({ ...fresh, surfaces: ["server", "tui"] }, { ...filter, opencode: "tui" }, now), true, "filter: server and TUI runs in the CLI")
assert.equal(matches({ ...fresh, surfaces: ["server"] }, { ...filter, opencode: "tui" }, now), false, "filter: server-only is not a TUI plugin")
assert.equal(matches({ ...fresh, opencode: "v1", surfaces: ["tui"] }, { ...filter, opencode: "tui" }, now), false, "filter: v1 is not CLI compatible")
assert.equal(matches({ ...fresh, opencode: "both", surfaces: ["tui"] }, { ...filter, opencode: "tui" }, now), true, "filter: both is CLI compatible")
// TUI-only packages export only ./tui and belong in cli.json; anything with a server surface stays in opencode.jsonc.
assert.equal(tuiOnlyExports({ "./tui": "./src/tui.ts" }), true, "exports: TUI-only package")
assert.equal(tuiOnlyExports({ ".": "./src/index.ts", "./tui": "./src/tui.ts" }), false, "exports: server plus TUI")
assert.equal(tuiOnlyExports({ "./gui-experimental": "./gui/plugin.toml", "./tui": "./src/tui.ts" }), false, "exports: GUI plus TUI")
assert.equal(tuiOnlyExports({ ".": "./src/index.ts" }), false, "exports: server-only package")
assert.equal(tuiOnlyExports(undefined), false, "exports: no export map")
console.log("sort and filter checks passed")

// The pairing behind the switch list: a "-" line may spell the plugin as the runtime id, as the package, or with a
// version, while the package line may not. Each of these has been seen in a real config.
const off = pairDisabled(["opencode-tavily", "-tavily"])
assert.equal(off.get("-tavily"), "opencode-tavily", "disable: id line pairs with the package")
const versioned = pairDisabled(["@scope/thing", "-@scope/thing@1.2.3"])
assert.equal(versioned.get("-@scope/thing@1.2.3"), "@scope/thing", "disable: versioned line pairs")
const scoped = pairDisabled(["@magpie-community/opencode-zcode-auth", "-@magpie-community/opencode-zcode-auth"])
assert.equal(scoped.get("-@magpie-community/opencode-zcode-auth"), "@magpie-community/opencode-zcode-auth", "disable: scoped id keeps its scope")
assert.equal(pairDisabled(["opencode-seatbelt"]).size, 0, "disable: none is not a match")
assert.equal(pairDisabled(["foo", "-opencode-foo"]).size, 0, "disable: opencode- prefix is not a shorthand for foo")
assert.equal(pairDisabled(["@a/opencode-foo", "@a/foo", "-foo"]).size, 0, "disable: ambiguous shorthand pairs nothing")
const exact = pairDisabled(["foo", "opencode-foo", "-opencode-foo"])
assert.equal(exact.get("-opencode-foo"), "opencode-foo", "disable: exact match wins over shorthand ambiguity")
const sharedOne = pairDisabled(["opencode-foo", "@a/opencode-foo", "-opencode-foo", "-foo"])
assert.equal(sharedOne.get("-opencode-foo"), "opencode-foo", "disable: exact pair still works")
assert.equal(sharedOne.has("-foo"), false, "disable: shorthand stays unpaired when another active package shares its core name")
const sharedTwo = pairDisabled(["@a/opencode-foo", "@a/foo", "-@a/opencode-foo", "-foo"])
assert.equal(sharedTwo.get("-@a/opencode-foo"), "@a/opencode-foo", "disable: scoped exact pair works")
assert.equal(sharedTwo.has("-foo"), false, "disable: shorthand stays unpaired when a paired package shares its core name")
console.log("disable pairing checks passed")

// Where a package's downloaded copies live, so uninstalling can remove them.
assert.deepEqual(cacheSlot("opencode-tavily"), { dir: "", prefix: "opencode-tavily@" }, "cache: plain name")
assert.deepEqual(cacheSlot("@cortexkit/opencode-magic-context"), { dir: "@cortexkit", prefix: "opencode-magic-context@" }, "cache: scoped name")
console.log("cache slot checks passed")

// The GUI helper is plain CommonJS with no requires; load it in a function scope to test its pure helpers.
const guiModule = { exports: {} }
new Function("module", "exports", readFileSync(new URL("../gui/lib.js", import.meta.url), "utf8"))(guiModule, guiModule.exports)
const { errorText, compact, highlightSegments } = guiModule.exports
// Errors arrive as keys, sometimes with detail from the tool that failed; raw CLI output must pass through.
const t = (key) => (key === "err.busy" ? "busy" : key === "err.catalogFailed" ? "catalog failed:" : key)
assert.equal(errorText("err.busy", t), "busy", "error: key is translated")
assert.equal(errorText("err.catalogFailed HTTP 500", t), "catalog failed: HTTP 500", "error: detail survives")
assert.equal(errorText("npm ERR! 404", t), "npm ERR! 404", "error: raw output is not translated")
assert.equal(compact(460700), "460.7k", "compact: thousands")
assert.equal(compact(1200000), "1.2m", "compact: millions")
assert.deepEqual(
  highlightSegments("OpenCode plugin", "code"),
  [{ text: "Open", match: false }, { text: "Code", match: true }, { text: " plugin", match: false }],
  "highlight: case-insensitive Latin token",
)
assert.deepEqual(
  highlightSegments("插件市场", "市场"),
  [{ text: "插件", match: false }, { text: "市场", match: true }],
  "highlight: Chinese token",
)
assert.deepEqual(highlightSegments("no match", "zzz"), [{ text: "no match", match: false }], "highlight: no match stays plain")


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

const three = `{\n  "plugins": [\n    "a",\n    "b",\n    "c"\n  ]\n}\n`
assert.deepEqual(pluginsOf(removeEntry(three, "b")), ["a", "c"], "jsonc: removing a middle entry keeps the comma after the first")
assert.match(removeEntry(three, "b"), /"a",\n    "c"/, "jsonc: middle removal does not touch the previous comma")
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
assert.throws(() => addEntry(`{"theme": "dark"}`, "-x"), /err\.configNoPlugins/, "add: no plugins array is an error, not a silent write")

// Real JSONC has trailing commas, and comments or strings may contain the key text.
const tricky = `{
  // "plugins": ["not-this-one"]
  "note": "\\"plugins\\": [\\"not-this-one\\"]",
  "plugins": [
    "a",
  ],
}
`
assert.deepEqual(pluginsOf(tricky), ["a"], "jsonc: trailing commas, comments and strings parse")
const trickyAdded = addEntry(tricky, "b")
assert.deepEqual(pluginsOf(trickyAdded), ["a", "b"], "jsonc: add edits the real plugins array")
assert.match(trickyAdded, /not-this-one/, "jsonc: comment and string stay untouched")
assert.deepEqual(pluginsOf(removeEntry(trickyAdded, "b")), ["a"], "jsonc: remove edits the real plugins array")
// A trailing comment after the last entry must not swallow the new comma; comments mentioning an entry are untouched.
const commented = `{\n  "plugins": [\n    "a" // keep\n  ]\n}\n`
const commentedAdded = addEntry(commented, "b")
assert.deepEqual(pluginsOf(commentedAdded), ["a", "b"], "jsonc: add after a line comment keeps valid syntax")
assert.match(commentedAdded, /"a", \/\/ keep/, "jsonc: comma goes before the trailing comment")
const commentOnly = `{\n  "plugins": [\n    // keep only\n  ]\n}\n`
const commentOnlyAdded = addEntry(commentOnly, "b")
assert.deepEqual(pluginsOf(commentOnlyAdded), ["b"], "jsonc: add into a comment-only array")
assert.match(commentOnlyAdded, /keep only/, "jsonc: comment-only array keeps its comment")
const inlineComment = `{"plugins": ["a", /* keep */]}`
assert.deepEqual(pluginsOf(addEntry(inlineComment, "b")), ["a", "b"], "jsonc: inline block comment after entry")
assert.deepEqual(pluginsOf(addEntry(`{"plugins": [/* keep */]}`, "b")), ["b"], "jsonc: inline comment-only array")
const danglingAfterComment = `{\n  "plugins": [\n    "a", // keep\n    "b"\n  ]\n}\n`
const afterCommentRemoved = removeEntry(danglingAfterComment, "b")
assert.deepEqual(pluginsOf(afterCommentRemoved), ["a"], "jsonc: removing last entry drops comma before a comment")
assert.doesNotMatch(afterCommentRemoved, /"a",/, "jsonc: dangling comma before comment is removed")
const trailingComment = `{\n  "plugins": [\n    "a",\n    "b"\n    // keep\n  ]\n}\n`
assert.deepEqual(pluginsOf(removeEntry(trailingComment, "b")), ["a"], "jsonc: removing last entry drops comma before trailing comment")
const otherArray = `{\n  "other": [\n    1,\n  ],\n  "plugins": [\n    "a",\n    "b"\n  ]\n}\n`
const otherRemoved = removeEntry(otherArray, "b")
assert.deepEqual(pluginsOf(otherRemoved), ["a"], "jsonc: plugins entry removed")
assert.match(otherRemoved, /"other": \[\n    1,\n  \]/, "jsonc: unrelated array comma is untouched")
const mention = `{\n  "plugins": [\n    // mention "b" here\n    "a",\n    "b"\n  ]\n}\n`
const mentionRemoved = removeEntry(mention, "b")
assert.deepEqual(pluginsOf(mentionRemoved), ["a"], "jsonc: remove ignores the same text in a comment")
assert.match(mentionRemoved, /mention "b" here/, "jsonc: comment mentioning the entry is untouched")
console.log("config: plugin switch edits round-trip")

// Object-form entries ({ package, options }) share the same array, so edit helpers must see and preserve them.
const objects = `{
  "plugins": [
    "a",
    {
      "package": "b@1.0.0",
      "options": { "x": 1 }
    }
  ]
}
`
assert.equal(entrySpec("a@1.0.0"), "a@1.0.0", "entries: string spec")
assert.equal(entrySpec({ package: "b@1.0.0" }), "b@1.0.0", "entries: object package spec")
assert.equal(entrySpec(42), "", "entries: unknown scalar has no spec")
assert.equal(pluginsElements(objects).length, 2, "entries: strings and objects are both elements")
const withoutObject = removePluginEntries(objects, (entry) => entrySpec(entry).startsWith("b@"))
assert.deepEqual(pluginsOf(withoutObject), ["a"], "entries: object entry is removed from the array")
assert.doesNotMatch(withoutObject, /"x": 1/, "entries: removed object content is gone")
const retargeted = retargetPluginEntries(objects, (entry) => entrySpec(entry).startsWith("b@"), "b@2.0.0")
assert.deepEqual(pluginsOf(retargeted), ["a", { package: "b@2.0.0", options: { x: 1 } }], "entries: retarget keeps options")
const inlineObjects = `{"plugins": [{"package": "a@1"}, {"package": "b@1"}]}`
assert.deepEqual(pluginsOf(removePluginEntries(inlineObjects, (entry) => entrySpec(entry) === "a@1")), [{ package: "b@1" }], "entries: inline object removal keeps the comma sane")
assert.deepEqual(pluginsOf(retargetPluginEntries(inlineObjects, (entry) => entrySpec(entry) === "b@1", "b@2")), [{ package: "a@1" }, { package: "b@2" }], "entries: inline object retarget")
console.log("config: object-form entries")



// README previews: Markdown and HTML images in order, relative paths against the default branch, and decoration/unsafe URLs dropped.
const readme = `# Demo
<img src="assets/logo.png" alt="Logo">
[![Build](https://img.shields.io/github/actions/workflow/status/a/b/ci.yml)](https://x)
![Demo](assets/screen%201.png "shot")
<img src="https://user-images.githubusercontent.com/1/a.png" alt="App">
![Ref][shot]
![Angle](<assets/my shot.png>)
![Pixel](http://127.0.0.1/tracker.png)
![Data](data:image/png;base64,AAAA)
![Vector](assets/diagram.svg)
[shot]: ./docs/anim.gif
\`\`\`md
![Ignored](assets/code.png)
\`\`\`
`
const previews = readmeImageCandidates(readme, "acme", "demo")
assert.deepEqual(
  previews,
  [
    "https://raw.githubusercontent.com/acme/demo/HEAD/assets/screen%201.png",
    "https://user-images.githubusercontent.com/1/a.png",
    "https://raw.githubusercontent.com/acme/demo/HEAD/docs/anim.gif",
    "https://raw.githubusercontent.com/acme/demo/HEAD/assets/my%20shot.png",
  ],
  "readme: content images resolved and decoration/private hosts skipped",
)
assert.deepEqual(readmeImageCandidates("![Blob](https://github.com/acme/demo/blob/main/app.png?raw=true)", "acme", "demo"), ["https://raw.githubusercontent.com/acme/demo/main/app.png"], "readme: GitHub blob images become raw URLs")
assert.deepEqual(readmeImageCandidates("![Remote](https://example.com/shot.webp)", "acme", "demo"), [], "readme: non-GitHub hosts are rejected")
assert.deepEqual(readmeImageCandidates("![Remote](http://example.com/shot.png)", "acme", "demo"), [], "readme: non-GitHub http URLs are rejected")
assert.deepEqual(readmeImageCandidates("![IP](https://10.0.0.5/shot.png)", "acme", "demo"), [], "readme: private hosts are rejected")
assert.deepEqual(
  readmeImageCandidates("![Camo](https://camo.githubusercontent.com/abc/example.png)", "acme", "demo"),
  ["https://camo.githubusercontent.com/abc/example.png"],
  "readme: GitHub image hosts are allowed",
)
console.log("readme preview image candidates ok")


// Preview ranking picks real screenshots/demos over logos, banners and charts; no usable image means no preview.
const rankingReadme = `# Demo
![Logo](assets/logo.png)
![Build](https://img.shields.io/badge/build-passing-green)
![Hero](assets/hero.png)
## Numbers
![Chart](assets/chart.png)
## Screenshots
![Settings panel](assets/settings.png)
![Demo](assets/demo.gif)
<IMG src="assets/tiny.png" width="48" height="30">
<img src="assets/architecture.png" alt="Architecture diagram">
`
assert.deepEqual(
  rankReadmeImages(rankingReadme, "acme", "demo"),
  [
    "https://raw.githubusercontent.com/acme/demo/HEAD/assets/demo.gif",
    "https://raw.githubusercontent.com/acme/demo/HEAD/assets/settings.png",
  ],
  "preview ranking prefers demo/screenshot media and filters decorations",
)
assert.deepEqual(
  rankReadmeImages("![Logo](assets/logo.png)\n<img src=\"assets/cover.png\">\n## Benchmarks\n![Chart](assets/chart.png)", "acme", "demo"),
  [],
  "preview ranking returns nothing when only banners, logos or charts exist",
)
console.log("readme preview ranking ok")


// dsh-market-style semantic ranking: nearby prose, headings, Chinese words and declared HTML dimensions matter.
const semanticReadme = `# Demo
<img src="assets/top.png" width="800" height="450">
## 界面
<img src="assets/settings-panel.png" width="800" height="450" alt="设置面板">
## 效果
<img src="assets/overview.png" width="800" height="450" alt="完整界面预览">
`
const semanticRanked = rankReadmeImages(semanticReadme, "acme", "demo")
assert.equal(semanticRanked[0], "https://raw.githubusercontent.com/acme/demo/HEAD/assets/overview.png", "preview ranking: complete preview beats partial settings crop")
assert.ok(semanticRanked.includes("https://raw.githubusercontent.com/acme/demo/HEAD/assets/top.png"), "preview ranking: early plain landscape image still passes when not decorative")
assert.equal(rankReadmeImages(`![shot](assets/demo.png)`, "acme", "demo").length, 1, "preview ranking: a later plain image passes")
assert.deepEqual(rankReadmeImages(`![shot](assets/demo.png)`, "acme", "demo"), [
  "https://raw.githubusercontent.com/acme/demo/HEAD/assets/demo.png",
], "preview ranking: GitHub-relative preview URL")
assert.equal(
  rankReadmeImages(`![Small](assets/shot.png)\n<img src="assets/dim.png" width="100" height="100">`, "acme", "demo").filter((x) => x.endsWith("dim.png")).length,
  0,
  "preview ranking: tiny declared dimensions are rejected",
)
console.log("readme semantic ranking ok")
