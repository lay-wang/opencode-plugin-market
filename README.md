# opencode-plugin-market

[![npm](https://img.shields.io/npm/v/opencode-plugin-market)](https://www.npmjs.com/package/opencode-plugin-market)
[![license](https://img.shields.io/npm/l/opencode-plugin-market)](LICENSE)

**A plugin marketplace inside the OpenCode desktop app.** Browse 3,600+ plugins, search them, filter them, install or remove them, and turn any of them on or off from the conversation, without leaving the app or editing a config file. The whole page is in English or Chinese, following the app's interface language.

The desktop app can list what you already have, but there is no way to *discover* plugins: no catalog, no search, no install button. This adds that page under **Settings › Plugin Market**, plus a switch icon in the session header that reaches the plugins the market itself cannot list, such as ones loaded from a local directory.

![Settings › Plugin Market](docs/settings.jpg)

<p align="center">
  <img src="docs/filters.jpg" width="49%" alt="Sort by relevance, downloads, stars, date added or last commit, then filter by recency, API version, maintenance state and stars" />
  <img src="docs/toggle.jpg" width="49%" alt="Every plugin in your configuration gets a switch and an uninstall button, plus the skills you can insert into the prompt" />
</p>

## Install

```sh
opencode plugin add opencode-plugin-market
```

Open **Settings › Plugin Market**. The catalog loads on first open and is cached for 12 hours.

## What you can do

- **Search** across package names, titles, descriptions and category names, in English and in Chinese, whichever the app is set to.
- **Sort** by relevance, downloads per month, stars, or last commit, in either direction.
- **Filter** by category, maintenance health, host version (V1/V2), last commit within 1 day to a year, and minimum stars.
- **Compatible by default.** The catalog's version field says which API a plugin targets, not where it runs: 282 plugins are terminal-UI only and would do nothing here. The first view keeps what the desktop app can actually load — a server or GUI surface on this API version — and cards still tag anything TUI-only, so turning the filter off does not hide the distinction.
- **Keep a shortlist**: the star on a card saves it to **Saved**, the eye icon hides a plugin from **Discover** and lists it under **Blocked**. Both lists live in the app's own storage, not in your config.
- **Install** runs `opencode plugin add <name>@<version>` through the CLI, pinned to the npmjs version; a package not yet in the npm cache can take a few minutes, so the page polls a job instead of waiting on one call. **Uninstall** drops the entry from your config and removes the package's downloaded copies.
- The page waits until the server has actually loaded or dropped the plugin, so it never shows a stale state.
- A plugin that installs but fails to load is reported with its error instead of silently appearing installed — the usual failure is a V1 plugin that only exports named symbols instead of a default plugin definition.
- **Switch plugins on and off** from the header icon: every entry in your config gets a switch, including the ones with no UI of their own and the ones the catalog does not know. Disabling writes `"-<id>"` to the end of `plugins[]`, applied on the spot and kept across restarts; the file keeps its formatting and comments, and nothing is written unless it re-parses to exactly the intended change.
- **Insert a skill** into the prompt from the same list: click one and `@skill-id` is appended and focused.
- The header icon can be hidden in **Settings › Plugin Market** (it is on by default) and reached through the command palette instead.

## Requirements

- OpenCode desktop 2.6.4 or newer (the GUI is a Psychoscript `plugin.toml` plugin, contract 1.22; Electron `.cjs` bundles no longer load).
- Network access to `www.opendock.net` for the catalog.

## Notes

- The catalog is OpenDock's public API, `https://www.opendock.net/api/v1/catalog` — requested once per language, so names, descriptions and category labels read in whichever language the app is set to. It is cached for 12 hours, a stale copy is used when the API is unreachable, and the refresh button re-fetches immediately.
- This used to read `src/data/plugins.json` in the OpenDock repo. That file stopped being refreshed on 2026-11-29 while the site kept moving, so the page disagreed with opendock.net about versions and categories. The API is the live one.
- **Installing a plugin runs third-party code inside your OpenCode server, with your privileges.** Nothing in this catalog is reviewed. Every install asks for confirmation, naming the package, the registry and the file it writes.
- The plugin only calls the `opencode plugin` CLI to download a package, exactly the command you would type. The config file is written by the plugin itself, because the CLI edits `opencode.json` even when the app reads `opencode.jsonc` and end up loading the plugin twice.
- Installs and updates pin the exact version npm publishes, e.g. `@scope/name@1.2.3`. A bare spec is resolved through this machine's npm mirror, whose `latest` can lag behind npmjs by hours — which is what made an update look finished while the old version kept loading.
- This package now includes what `opencode-plugin-toggle` did. Having both installed shows two header icons, and the older package is deprecated; remove it from your `plugins` array.
- V1 plugins are tagged in the list. They will fail to load on OpenCode 2 — the tag is a warning, not a filter.

## Development

The GUI half is plain CommonJS (no build step): `gui/plugin.toml` plus `gui/init.js`, `gui/market.js`, `gui/toggle.js`, catalogs in `gui/locales/`, the icon in `gui/icons/logo.svg`. The server half lives in `src/` and exposes RPC under `plugin-market`.

```sh
npm test
```

Point `plugins` in `~/.config/opencode/opencode.jsonc` at this directory to load it from source.

## Releasing

Publishing is done by hand, so the tarball on npm is exactly what the tag points at.

```sh
npm test
git commit -am "…" && git tag -a v0.2.3 -m "0.2.3"
git push origin main v0.2.3
npm publish --access public --registry=https://registry.npmjs.org
```

- `--registry` is required: the machine's default is a read-only mirror (`npmmirror`), and publishing there fails with `ENEEDAUTH`.
- npm asks for a one-time password from the authenticator. Pass `--otp=123456` to skip the prompt.
- A `PUT 202` means "being processed" — the version shows up in `npm view` a minute or two later.
- Tags are a record only. There is no CI publisher, and no provenance signature on these builds.

## License

MIT
