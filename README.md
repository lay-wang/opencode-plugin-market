# opencode-plugin-market

[![npm](https://img.shields.io/npm/v/opencode-plugin-market)](https://www.npmjs.com/package/opencode-plugin-market)
[![license](https://img.shields.io/npm/l/opencode-plugin-market)](LICENSE)

**A plugin marketplace inside the OpenCode desktop app and terminal CLI.** Browse 3,600+ plugins, search them, filter them, install or remove them, and turn any of them on or off from the conversation, without leaving the app or editing a config file. The desktop page is in English or Chinese, following the app's interface language; the CLI dialog follows the terminal locale (`LANG`).

The desktop app can list what you already have, but there is no way to *discover* plugins: no catalog, no search, no install button. This adds that page under **Settings › Plugin Market**, a switch icon in the session header that reaches the plugins the market itself cannot list, and a `/market` dialog in the OpenCode CLI terminal.

## Install

Check your OpenCode Desktop version first — the GUI formats are not compatible across the 2.6 boundary:

| OpenCode Desktop | Install | GUI format |
| --- | --- | --- |
| 2.6.4 or newer | `opencode plugin add opencode-plugin-market` (0.7.0+) | PsychoScript `plugin.toml` |
| older than 2.6.4 | `opencode plugin add opencode-plugin-market@0.5.5` | legacy Electron `.cjs` |

0.7.0 requires the PsychoScript GUI introduced around OpenCode 2.6; older hosts cannot load its Settings page, header icon or Toggle dialog. 0.5.5 is the last release with the legacy GUI. The plugin version is independent of the OpenCode version number.

Open **Settings › Plugin Market**. The catalog loads on first open and is cached for 12 hours.

## What you can do

- **Search** across package names, titles, descriptions and category names, in English and Chinese, whichever the app is set to. Results rank match relevance with quality (GitHub stars and monthly downloads) within each tier; matching words are highlighted and the first hit carries a Best match badge. Typos fall back to stricter fuzzy matching only when nothing matches exactly.
- **Sort** by relevance, downloads per month, stars, or last commit, in either direction. Search, filter, sort and tab changes return to page 1. Category chips scroll horizontally in a single row on wide windows and collapse to a dropdown on narrow ones.
- **Filter** by category, maintenance health, host version (V1/V2), last commit within 1 day to a year, and minimum stars.
- **Compatible by default.** The catalog's version field says which API a plugin targets, not where it runs: 282 plugins are terminal-UI only and would do nothing here. The first view keeps what the desktop app can actually load — a server or GUI surface on this API version — and cards still tag anything TUI-only, so turning the filter off does not hide the distinction.
- **Keep a shortlist**: the star on a card saves it to **Saved**, the eye icon hides a plugin from **Discover** and lists it under **Blocked**. Both lists live in the app's own storage, not in your config.
- **Search npm for unlisted plugins**: the **Unlisted npm** tab sits with Discover/Installed/Saved/Blocked and states up front that these packages are not listed or reviewed by OpenDock. It searches npm full text for OpenCode plugins the catalog does not cover, keeps only packages that declare an OpenCode plugin surface (a plugin dependency, a TUI/GUI export, or explicit "OpenCode plugin" wording for hook-only server plugins), and shows the same card layout ranked by monthly npm downloads plus GitHub stars. Every list has numbered pages (12 results per page, Previous / page numbers / Next); the npm tab pages through up to 60 validated hits, and installing or uninstalling asks for the usual confirmation with an unlisted-source warning.
- **Preview images**: for the current page the plugin reads each GitHub repository's README (Markdown and `<img>`, relative paths resolved; GitHub image hosts only), drops badges, shields, logos, banners, hero/cover art, charts, diagrams and tiny icons, then ranks up to six candidates with dsh-market-style semantics: preview/screenshot/demo words in alt/title, path, heading and nearby prose, full-vs-partial interface wording, Chinese/English terms, document position and declared dimensions. The card shows up to two ranked screenshots together in a horizontal strip (132×88 contain-fit tiles, like dsh-market's card strip — not a single cropped cover); the remaining candidates open in the App Store-style fullscreen gallery at the matching image, with a large contain-fit preview, previous/next navigation and a thumbnail strip. Card tags show only the category and relevant warnings; raw package keywords are not shown. The install confirmation shows up to six screenshots in a larger horizontal strip (200×136 tiles; click any thumbnail for the native full-size image viewer). Repositories with no usable screenshot/demo image — or no GitHub repository — render as compact text cards with no image and no empty frame. Only URLs are cached server-side (bounded, with failed network lookups retried after 2 minutes); the server uses the macOS system proxy when one is configured so `raw.githubusercontent.com` works on proxied networks. Thumbnail bytes are not cached by the plugin: the GUI reserves card slots, loads up to 10 images at a time, prioritizes visible/top-of-page cards and their first screenshots, and queues secondary tiles and lower cards behind them. Gallery images load on demand and are released when the gallery closes.
- **Install** runs `opencode plugin add <name>@<version>` through the CLI, pinned to the npmjs version; a package not yet in the npm cache can take a few minutes, so the page polls a job instead of waiting on one call. **Uninstall** asks first, then drops the entry from your config and removes the package's downloaded copies.
- The page waits until the server has actually loaded or dropped the plugin, so it never shows a stale state.
- A plugin that installs but fails to load is reported with its error instead of silently appearing installed — the usual failure is a V1 plugin that only exports named symbols instead of a default plugin definition.
- **Switch plugins on and off** from the header icon: every entry in your config gets a switch, including the ones with no UI of their own and the ones the catalog does not know. Disabling writes `"-<id>"` to the end of `plugins[]`, applied on the spot and kept across restarts; the file keeps its formatting and comments, and nothing is written unless it re-parses to exactly the intended change.
- **Insert a skill** into the prompt from the same list: click one and `@skill-id` is appended and focused.
- The header icon can be hidden in **Settings › Plugin Market** (it is on by default) and reached through the command palette instead.

## Terminal (CLI)

The package also exposes a `./tui` part, picked up automatically by the OpenCode CLI when the package is in your `plugins`. In the terminal run `/market` (or pick **Plugin Market** in the command palette):

- **Browse** TUI-compatible plugins: API v2/`both` with a `tui` surface, including terminal-only plugins the desktop filter hides. Search ranks text relevance with popularity and upkeep, marks the best match, and offers a Details entry with the full description, stats, health and category. Filters cover category, health, minimum stars and sort order.
- **Installed & updates** shows the configured npm inventory: catalog entries plus installed packages OpenDock does not list. Update all updates every pending plugin after one confirmation; each entry can also be updated, inspected or uninstalled on its own.
- **Search npm (unlisted)** looks at npm packages OpenDock has not listed, keeps only packages that declare an OpenCode plugin surface, shows downloads and stars, and can filter results in place. A package-looking query (for example `opencode-foo` or `@scope/name`) can install that exact package directly when it is not among the results.
- **Refresh** bypasses the 12-hour catalog cache.

Terminal-only plugins (a package whose `exports` has only `./tui`) are written to `cli.json` rather than `opencode.jsonc`, because OpenCode's server never loads them. They take effect the next time the terminal UI starts. Plugins with a server part still go to `opencode.jsonc` and are verified in the running server.

## Requirements

- OpenCode Desktop 2.6.4 or newer for 0.7.0 (the GUI is a PsychoScript `plugin.toml` plugin, contract 1.22; Electron `.cjs` bundles no longer load). On older releases, pin `opencode-plugin-market@0.5.5`.
- OpenCode CLI 2.6+ for the `/market` terminal dialog (`exports["./tui"]`).
- Network access to `www.opendock.net` for a fresh catalog and `registry.npmjs.org` for npm search; the last cached catalog keeps working offline.

## Notes

- The catalog is OpenDock's public API, `https://www.opendock.net/api/v1/catalog` — requested once per language (`locale=en` and `locale=zh` together), so descriptions and category labels read in whichever language the app is set to. It is cached for 12 hours, a stale copy is used when the API is unreachable, and the refresh button bypasses both caches to fetch it immediately. If the Chinese request fails, English descriptions are shown temporarily and the catalog retries within 5 minutes instead of caching the untranslated copy for 12 hours.
- This used to read `src/data/plugins.json` in the OpenDock repo. That file stopped being refreshed on 2026-11-29 while the site kept moving, so the page disagreed with opendock.net about versions and categories. The API is the live one.
- **Installing a plugin runs third-party code inside your OpenCode server, with your privileges.** Nothing in this catalog is reviewed, and plugins found through npm search are not even listed there. Every install asks for confirmation naming the package; the desktop page also names the registry and the file it writes, and the CLI dialog repeats the unlisted-source warning.
- A plugin found through npm search must depend on an OpenCode package (`@opencode/plugin`, `@opencode-ai/plugin`, …), export `./tui`/`./gui-experimental`, or explicitly describe itself as an OpenCode plugin (for hook-only server plugins). A keyword alone is not enough. Results come from the top 250 npm full-text matches and are paged over at most 60 validated hits.
- Preview images are read only from the package's GitHub repository (`raw.githubusercontent.com` README); this host does not use the `api.github.com` rate limit. Packages without a GitHub repository or a usable README image show no image; there is no auto-generated social-card fallback. README images are accepted only from GitHub image hosts (`raw.githubusercontent.com`, `user-images.githubusercontent.com`, `camo.githubusercontent.com`, `github.com`) over HTTPS and non-SVG; other hosts, tiny icons and non-image responses are rejected before loading. Screenshot selection follows the dsh-market approach (semantic + nearby text + heading + declared dimensions, up to 6 candidates).
- The plugin only calls the `opencode plugin` CLI to download a package, exactly the command you would type. The CLI runs against a temporary copy of your config, so files it writes cannot touch the live `opencode.jsonc`/`opencode.json`; the plugin edits the real file itself, because the CLI otherwise edits `opencode.json` even when the app reads `opencode.jsonc` and ends up loading the plugin twice.
- Installs and updates pin the exact version npm publishes, e.g. `@scope/name@1.2.3`. A bare spec is resolved through this machine's npm mirror, whose `latest` can lag behind npmjs by hours — which is what made an update look finished while the old version kept loading.
- This package now includes what `opencode-plugin-toggle` did. Having both installed shows two header icons, and the older package is deprecated; remove it from your `plugins` array.
- V1 plugins are tagged in the list. They will fail to load on OpenCode 2 — the tag is a warning, not a filter.

## Development

The GUI half is plain CommonJS (no build step): `gui/plugin.toml` plus `gui/init.js`, `gui/market.js`, `gui/toggle.js`, catalogs in `gui/locales/`, the icon in `gui/icons/logo.svg`. The terminal half is `src/tui.ts` (native dialogs only, no JSX build). The server half lives in `src/` and exposes RPC under `plugin-market`.

```sh
npm test
```

Point `plugins` in `~/.config/opencode/opencode.jsonc` at this directory to load it from source.

## Releasing

Publishing is done by hand, so the tarball on npm is exactly what the tag points at.

```sh
npm test
git commit -am "…" && git tag -a v0.7.0 -m "0.7.0"
git push origin main v0.7.0
npm publish --access public --registry=https://registry.npmjs.org
```

- `--registry` is required: the machine's default is a read-only mirror (`npmmirror`), and publishing there fails with `ENEEDAUTH`.
- npm asks for a one-time password from the authenticator. Pass `--otp=123456` to skip the prompt.
- A `PUT 202` means "being processed" — the version shows up in `npm view` a minute or two later.
- Tags are a record only. There is no CI publisher, and no provenance signature on these builds.

## License

MIT
