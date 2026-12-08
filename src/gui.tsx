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
      discover: "Discover",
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
      d7: "7 days",
      d30: "30 days",
      d180: "6 months",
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
      showToggle: "Header button",
      showToggleDesc: "Turn plugins on and off, and insert skills, from the session header.",
    },
    zh: {
      title: "插件市场",
      search: "搜索",
      searchHint: "搜索 2700+ 个插件",
      installedOnly: "已安装",
      discover: "发现",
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
      d7: "7 天内",
      d30: "30 天内",
      d180: "半年内",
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
      showToggle: "显示标题栏开关",
      showToggleDesc: "在会话标题栏加一个开关按钮。",
    },
  },
  setup(ctx) {
    // Global and kept across windows and restarts: whether the header button shows at all.
    const header = ctx.storage.store("toggle", {
      schema: Schema.Struct({ header: Schema.Boolean }),
      initial: { header: true },
    })
    const shown = () => header.value?.header ?? true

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
                <ctx.ui.IconButton icon="sliders" size="small" label={ctx.t("toggle")} onClick={() => open(input.screen)} />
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
      render: () => <MarketPage toggle={header} />,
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
