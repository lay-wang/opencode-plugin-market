"use strict"

const ui = require("@opencode/ui")
const { rpc, errorText, messageOf } = require("./lib")

/** The session header switch and its dialog: plugins on and off, uninstall, and skills inserted into the prompt. */
function registerToggle(ctx, shared) {
  const { changed, I18n, Server, Dialog, Composer, Layout, header } = shared
  const T = (key, args) => I18n.T(key, args)

  const state = {
    plugins: [],
    skills: [],
    loading: false,
    busy: null,
    error: null,
    loadError: null,
    confirm: null,
  }

  const showError = (error) => {
    state.error = errorText(messageOf(error), T)
  }
  const showLoadError = (error) => {
    state.loadError = errorText(messageOf(error), T)
  }
  const setResult = (result) => {
    state.error = result.ok ? null : result.error ? errorText(result.error, T) : T("failed")
  }

  const load = async () => {
    state.loading = true
    changed.Fire()
    try {
      const next = await rpc(Server, "toggles", {})
      state.plugins = next.plugins
      state.skills = next.skills
      state.loadError = null
    } catch (error) {
      showLoadError(error)
    } finally {
      state.loading = false
      changed.Fire()
    }
  }

  const openToggle = () => {
    state.error = null
    state.loadError = null
    state.confirm = null
    Dialog.Open("toggle")
    void load()
  }

  const flip = async (id, enabled) => {
    state.error = null
    state.busy = id
    changed.Fire()
    try {
      const result = await rpc(Server, "setEnabled", { id, enabled })
      setResult(result)
      await load()
    } catch (error) {
      showError(error)
    } finally {
      state.busy = null
      changed.Fire()
    }
  }

  const drop = async (plugin) => {
    state.error = null
    state.busy = plugin.id
    changed.Fire()
    try {
      const result = await rpc(Server, "removeSpec", { spec: plugin.spec, id: plugin.id })
      setResult(result)
      if (result.ok) state.confirm = null
      await load()
    } catch (error) {
      showError(error)
    } finally {
      state.busy = null
      changed.Fire()
    }
  }

  const pick = (id) => {
    Composer.InsertText(`@${id} `)
    Composer.Focus()
    Dialog.Close()
  }

  const heading = (title, hint) =>
    ui.row({ gap: 8, align: "center", mt: 8, mb: 2, w: "full" }, [
      ui.text(title, { size: 12, weight: "medium", color: "text-weaker" }),
      hint ? ui.text(hint, { size: 12, color: "text-weaker" }) : null,
    ])

  const pluginRow = (plugin) => {
    const dim = plugin.enabled === false
    return ui.row(
      { key: `plugin-${plugin.id}`, w: "full", gap: 12, align: "center", py: 6, opacity: dim ? 0.6 : 1 },
      [
        ui.col({ gap: 2, grow: 1, minW: 0 }, [
          ui.row({ gap: 8, align: "center", w: "full" }, [
            ui.text(plugin.label, { size: 13, weight: "medium", color: "text-base", noWrap: true, truncate: true }),
            plugin.version ? ui.text(plugin.version, { size: 12, color: "text-weaker" }) : null,
          ]),
          plugin.description
            ? ui.text(plugin.description, { size: 12, color: "text-weak", noWrap: true, truncate: true, w: "full" })
            : null,
          plugin.status === "failed"
            ? ui.text(plugin.error || T("failed"), { size: 12, color: "status-danger", wrap: true, w: "full" })
            : null,
        ]),
        plugin.toggleable
          ? ui.switch({
              key: `switch-${plugin.id}`,
              checked: plugin.enabled,
              disabled: state.busy === plugin.id,
              label: plugin.label,
              help: T("switchHint"),
              onChange: (event) => void flip(plugin.id, !!event.checked),
            })
          : null,
        ui.iconButton({
          key: `remove-${plugin.id}`,
          icon: "outline-trash",
          size: "small",
          variant: "ghost-muted",
          label: T("uninstall"),
          help: T("uninstall"),
          disabled: state.busy === plugin.id,
          onPress: () => {
            state.confirm = plugin
            changed.Fire()
          },
        }),
      ],
    )
  }

  const skillRow = (skill) =>
    ui.box(
      {
        key: `skill-${skill.id}`,
        role: "button",
        w: "full",
        py: 6,
        gap: 2,
        cursor: "pointer",
        hover: "surface-hover",
        onPress: () => pick(skill.id),
      },
      [
        ui.row({ gap: 8, align: "center", w: "full" }, [
          ui.text(skill.name, { size: 13, weight: "medium", color: "text-base" }),
          ui.text(skill.source === "plugin" ? T("fromPlugin") : skill.id, { size: 12, color: "text-weaker" }),
          ui.spacer({ grow: 1 }),
          ui.text(T("insert"), { size: 12, color: "text-weaker" }),
        ]),
        skill.description
          ? ui.text(skill.description, { size: 12, color: "text-weak", noWrap: true, truncate: true, w: "full" })
          : null,
      ],
    )

  const confirmView = () => {
    const plugin = state.confirm
    return ui.col({ key: "confirm", gap: 12, w: "full" }, [
      ui.text(T("removeTitle"), { size: 15, weight: "semibold", color: "text-strong", w: "full" }),
      ui.text(T("removeBody"), { size: 13, lineHeight: 20, color: "text-base", wrap: true, w: "full" }),
      ui.text(plugin.spec, { size: 12, color: "text-weak", mono: true, wrap: true, w: "full" }),
      ui.row({ gap: 8, justify: "end", w: "full" }, [
        ui.button({
          key: "cancel",
          text: T("cancel"),
          variant: "neutral",
          onPress: () => {
            state.confirm = null
            changed.Fire()
          },
        }),
        ui.button({
          key: "remove-ok",
          text: T("removeOk"),
          variant: "danger",
          loading: state.busy === plugin.id,
          onPress: () => void drop(plugin),
        }),
      ]),
    ])
  }

  const body = () => {
    const children = []
    if (state.error || state.loadError) {
      children.push(ui.text(state.error || state.loadError, { key: "error", size: 13, color: "status-danger", wrap: true, w: "full" }))
    }
    if (state.confirm) {
      children.push(confirmView())
    } else if (state.loading) {
      children.push(ui.box({ key: "loading", w: "full", py: 24, align: "center", justify: "center" }, [ui.loader({})]))
    } else {
      children.push(heading(`${T("plugins")} (${state.plugins.length})`))
      if (state.plugins.length === 0) {
        children.push(ui.text(T("empty"), { size: 12, color: "text-weaker", w: "full" }))
      }
      for (const plugin of state.plugins) children.push(pluginRow(plugin))
      children.push(heading(`${T("skills")} (${state.skills.length})`, T("hint")))
      if (state.skills.length === 0) {
        children.push(ui.text(T("empty"), { size: 12, color: "text-weaker", w: "full" }))
      }
      for (const skill of state.skills) children.push(skillRow(skill))
    }
    return children
  }

  ctx.AddDialog({
    id: "toggle",
    size: "x-large",
    render: (view) => {
      const locale = I18n.Locale().id
      return view.Memo("toggle", `${changed.Version()}:${locale}`, () =>
        ui.frame({ key: "toggle-root", w: "full", h: "full", pad: 16, gap: 12 }, [
          ui.dialogHeader({ title: T("toggle") }),
          ui.col({ key: "toggle-body", w: "full", grow: 1, gap: 2, scrollY: true }, body()),
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.button({
              key: "open-market",
              text: T("openMarket"),
              variant: "neutral",
              onPress: () => {
                Dialog.Close()
                Layout.OpenSettings("plugin-market")
              },
            }),
            ui.spacer({ grow: 1 }),
            ui.button({ key: "done", text: T("done"), variant: "contrast", onPress: () => Dialog.Close() }),
          ]),
        ]),
      )
    },
  })

  ctx.AddSlot({
    id: "toggle-button",
    at: "session.header",
    order: 10,
    render: (view) => {
      const locale = I18n.Locale().id
      return view.Memo("toggle-button", `${changed.Version()}:${header.Version()}:${locale}`, () => {
        if (!header.Get()) return null
        return ui.iconButton({
          key: "header-toggle",
          icon: "logo",
          size: "small",
          variant: "ghost",
          label: T("toggle"),
          help: T("toggle"),
          onPress: () => openToggle(),
        })
      })
    },
  })

  ctx.AddCommand({
    id: "toggle",
    get title() {
      return T("toggle")
    },
    get description() {
      return T("toggleCommand")
    },
    keywords: "toggle plugin 开关 插件 技能 skill",
    section: "navigation",
    run: () => openToggle(),
  })
}

module.exports = { registerToggle }
