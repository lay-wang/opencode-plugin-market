import { Command, Plugin, SettingsPage, Slot } from "@opencode/plugin/gui"
import { Schema } from "effect"
import MarketPage from "./market"
import ToggleView from "./toggle"

export default Plugin.define({
  i18n: {
    en: {
      title: "Plugin Market",
      search: "Search",
      searchHint: "Search 2,700+ plugins",
      installedOnly: "Installed",
      installedBadge: "installed",
      discover: "Discover",
      favorites: "Saved",
      hiddenTab: "Blocked",
      favorite: "Save",
      unfavorite: "Remove from saved",
      hide: "Hide",
      allCategories: "All",
      allCompatible: "All · Runs here",
      tuiOnly: "TUI only",
      empty: "Nothing matches these filters.",
      sortField: "Sort by",
      sortDir: "Direction",
      byScore: "Relevance",
      byDownloads: "Downloads / month",
      byStars: "Stars",
      byCreated: "Date added",
      byRecent: "Last commit",
      desc: "Descending",
      asc: "Ascending",
      anyTime: "Any time",
      compatAny: "Any host version",
      compatCurrent: "Runs in this app",
      whatChanged: "What changed",
      refresh: "Refresh catalog",
      catalog: "catalog updated",
      source: "All data from",
      pluginsUnit: "plugins",
      install: "Install",
      uninstall: "Uninstall",
      more: "Load more",
      month: "mo",
      risky: "risky",
      failed: "Failed",
      cancel: "Cancel",
      filters: "Filters",
      clear: "Clear",
      any: "Any",
      category: "Category",
      health: "Maintenance",
      healthy: "Healthy",
      warn: "Watch",
      danger: "Abandoned",
      version: "OpenCode version",
      unstated: "Unstated",
      recent: "Last commit",
      d1: "Last 24 hours",
      d7: "Last 7 days",
      d30: "Last 30 days",
      d90: "Last 90 days",
      d365: "Last year",
      starsTitle: "Minimum stars",
      viewCount: "Show {n} plugins",
      confirmTitle: "Install this plugin?",
      confirmBody:
        "Plugins run their own code inside this app's server, with the same access you have. Nothing here is reviewed. Only install from sources you trust.",
      confirmOk: "I understand, install",
      confirmSource: "Source",
      confirmWrites: "Writes",
      command: "Open the plugin market",
      update: "Update",
      updateAll: "Update all",
      updatesN: "{n} updates available",
      upToDate: "up to date",
      openPage: "Open on OpenDock",
      shortcut: "Shortcut",
      changeShortcut: "Change",
      shortcutHint: "The shortcut is a host setting; this opens Settings › Shortcuts with the command listed.",
      checkFailed: "Update check failed: ",
      toggle: "Plugins & Skills",
      toggleCommand: "Switch plugins, or insert a skill",
      openMarket: "Open plugin market",
      plugins: "Plugins",
      skills: "Skills",
      fromPlugin: "provided by a plugin",
      insert: "insert",
      hint: "click one to add it to your prompt",
      done: "Done",
      showToggle: "Toggle",
      switchHint: "Pauses this plugin without uninstalling it. The package stays installed and can be switched back on.",
      removeTitle: "Uninstall this plugin?",
      removeBody: "Its line is removed from your config, so it stops loading after a restart. The package stays in the local cache, so reinstalling it does not download again.",
      removeOk: "Uninstall",
      "err.badName": "That package name is not valid.",
      "err.configInvalid": "The rewritten config did not verify, so nothing was written.",
      "err.configMissing": "No opencode config file was found.",
      "err.catalogFailed": "Could not download the catalog:",
      "err.cliTimeout": "The command did not finish within 120 seconds.",
      "err.cliExit": "The command failed with exit code",
      "err.cliMissing": "The opencode command line tool was not found.",
      "err.notConfigured": "That plugin is not in your config.",
      "err.noLatest": "Could not read the latest version from npm. Try again.",
      "err.notLoaded": "Installed, but the server did not load it. A restart may be needed.",
      "err.loadFailed": "Loaded with an error:",
      "err.updateFailed": "The version did not change, so the update did not take effect.",
      "err.alreadyCurrent": "Already on the newest version.",
      "err.busy": "An install, update or switch is already running.",
      "err.self": "This plugin cannot remove itself.",
      showToggleDesc: "Show the plugin switch in the session header.",
    },
    zh: {
      title: "插件市场",
      search: "搜索",
      searchHint: "搜索 2700+ 个插件",
      installedOnly: "已安装",
      installedBadge: "已安装",
      discover: "发现",
      favorites: "收藏",
      hiddenTab: "已屏蔽",
      favorite: "收藏",
      unfavorite: "取消收藏",
      hide: "屏蔽",
      allCategories: "全部",
      allCompatible: "全部 · 兼容",
      tuiOnly: "仅 TUI",
      empty: "没有符合条件的插件。",
      sortField: "排序字段",
      sortDir: "排序方向",
      byScore: "综合评分",
      byDownloads: "下载量（近 30 天）",
      byStars: "Star 数",
      byCreated: "收录时间",
      byRecent: "最近提交",
      desc: "降序",
      asc: "升序",
      anyTime: "全部时间",
      compatAny: "显示全部",
      compatCurrent: "兼容当前版本（桌面版）",
      whatChanged: "更新内容",
      refresh: "刷新目录",
      catalog: "目录更新于",
      source: "全部数据来自",
      pluginsUnit: "个插件",
      install: "安装",
      uninstall: "卸载",
      more: "加载更多",
      month: "月",
      risky: "风险",
      failed: "失败",
      cancel: "取消",
      filters: "筛选",
      clear: "清除筛选",
      any: "不限",
      category: "分类",
      health: "维护状态",
      healthy: "维护活跃",
      warn: "需要留意",
      danger: "已归档或废弃",
      version: "OpenCode 版本",
      unstated: "未声明",
      recent: "最近提交",
      d1: "最近 1 天",
      d7: "最近 7 天",
      d30: "最近 30 天",
      d90: "最近 90 天",
      d365: "最近 1 年",
      starsTitle: "最低星标",
      viewCount: "查看 {n} 个插件",
      confirmTitle: "确认安装这个插件？",
      confirmBody: "插件会在这个应用的服务器里运行它自己的代码，权限和你本人一样。这里的插件没有任何审核，请只装你信任的来源。",
      confirmOk: "我已了解，安装",
      confirmSource: "来源",
      confirmWrites: "写入",
      command: "打开插件市场",
      update: "更新",
      updateAll: "全部更新",
      updatesN: "{n} 个插件可更新",
      upToDate: "已是最新",
      openPage: "在 OpenDock 打开",
      shortcut: "快捷键",
      changeShortcut: "修改",
      shortcutHint: "快捷键由宿主管理，这里直接跳到设置里的快捷键页面。",
      checkFailed: "检查更新失败：",
      toggle: "插件与技能",
      toggleCommand: "开关插件，或插入技能",
      openMarket: "打开插件市场",
      plugins: "插件",
      skills: "技能",
      fromPlugin: "由插件提供",
      insert: "插入",
      hint: "点击插入到输入框",
      done: "完成",
      showToggle: "Toggle",
      switchHint: "关闭只是暂停这个插件，不会卸载它。包仍然装着，可以随时再打开。",
      removeTitle: "卸载这个插件？",
      removeBody: "会从配置里删掉这一行，重启后不再加载。包仍留在本地缓存，重新安装不需要再下载。",
      removeOk: "卸载",
      "err.badName": "包名不合法。",
      "err.configInvalid": "改写后的配置校验失败，已放弃写入。",
      "err.configMissing": "找不到 opencode 配置文件。",
      "err.catalogFailed": "插件目录下载失败：",
      "err.cliTimeout": "命令超过 120 秒没有完成，已放弃。",
      "err.cliExit": "命令退出码",
      "err.cliMissing": "找不到 opencode 命令行。",
      "err.notConfigured": "配置里没有这个插件。",
      "err.noLatest": "查不到 npm 上的最新版本，请稍后再试。",
      "err.notLoaded": "安装完成，但服务端没有加载它，可能需要重启。",
      "err.loadFailed": "加载失败：",
      "err.updateFailed": "版本没有变化，更新没有生效。",
      "err.alreadyCurrent": "已经是最新版本。",
      "err.busy": "已有安装、卸载、更新或开关正在进行中，请稍等。",
      "err.self": "不能卸载插件市场自己。",
      showToggleDesc: "在会话标题栏显示插件开关按钮。",
    },
  },
  setup(ctx) {
    // Global and kept across windows and restarts: whether the header button shows at all.
    const header = ctx.storage.store("toggle", {
      schema: Schema.Struct({ header: Schema.Boolean }),
      initial: { header: true },
    })
    const shown = () => header.value?.header ?? true
    // Package names, not versions: an update keeps the plugin saved.
    const lists = ctx.storage.store("lists", {
      schema: Schema.Struct({ favorites: Schema.Array(Schema.String), hidden: Schema.Array(Schema.String) }),
      initial: { favorites: [], hidden: [] },
    })

    const open = (screen: Parameters<typeof ToggleView>[0]["screen"]) =>
      ctx.dialogs.open((dialog) => (
        <ctx.ui.Dialog
          title={ctx.t("toggle")}
          size="x-large"
          footer={
            <div style={{ display: "flex", gap: "8px" }}>
              <ctx.ui.Button
                variant="neutral"
                onClick={() => {
                  dialog.close()
                  ctx.layout.settings("plugin-market")
                }}
              >
                {ctx.t("openMarket")}
              </ctx.ui.Button>
              <ctx.ui.Button variant="contrast" onClick={dialog.close}>
                {ctx.t("done")}
              </ctx.ui.Button>
            </div>
          }
        >
          <ToggleView screen={screen} close={dialog.close} />
        </ctx.ui.Dialog>
      ))

    // The function form is withdrawn while the switch is off, so the button appears and disappears without a reload.
    ctx.add(Slot, () =>
      shown()
        ? {
            at: "session.header" as const,
            order: 10,
            render: (input: { screen: Parameters<typeof ToggleView>[0]["screen"] }) => (
              <ctx.ui.Tooltip value={ctx.t("toggle")}>
                <button
                  onClick={() => open(input.screen)}
                  aria-label={ctx.t("toggle")}
                  style={{
                    appearance: "none",
                    border: "none",
                    background: "none",
                    padding: "2px",
                    cursor: "pointer",
                    color: "inherit",
                    opacity: 0.75,
                    display: "inline-flex",
                    "align-items": "center",
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                    <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="4" fill="currentColor" opacity="0.14" />
                    <rect x="3" y="3" width="4" height="4" rx="1.2" fill="currentColor" />
                    <rect x="9" y="3" width="4" height="4" rx="1.2" fill="currentColor" opacity="0.55" />
                    <rect x="3" y="9" width="4" height="4" rx="1.2" fill="currentColor" opacity="0.55" />
                    <rect x="9" y="9" width="4" height="4" rx="1.2" fill="currentColor" opacity="0.28" />
                  </svg>
                </button>
              </ctx.ui.Tooltip>
            ),
          }
        : undefined,
    )

    ctx.add(SettingsPage, {
      id: "plugin-market",
      title: ctx.t("title"),
      icon: "extensions",
      // Bottom of the Settings nav, in the same group as About.
      group: "about",
      entries: [{ id: "plugin-market", title: ctx.t("title"), description: ctx.t("searchHint") }],
      render: () => <MarketPage toggle={header} lists={lists} />,
    })
    ctx.add(Command, {
      id: "open",
      get title() {
        return ctx.t("title")
      },
      description: ctx.t("command"),
      keywords: "market plugin 市场 插件 安装 install",
      section: "navigation",
      bind: "mod+shift+m",
      run: () => ctx.layout.settings("plugin-market"),
    })
    // Reachable when the header button is switched off.
    ctx.add(Command, {
      id: "toggle",
      get title() {
        return ctx.t("toggle")
      },
      description: ctx.t("toggleCommand"),
      keywords: "toggle plugin 开关 插件 技能 skill",
      section: "navigation",
      run: () => {
        const screen = ctx.screen.current()
        if (screen) open(screen)
      },
    })
  },
})
