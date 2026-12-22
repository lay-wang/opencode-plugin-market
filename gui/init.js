"use strict"

const plugin = require("@opencode/plugin")
const { registerMarket } = require("./market")
const { registerToggle } = require("./toggle")

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Dialog = ctx.GetService("Dialog")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")
  const Layout = ctx.GetService("Layout")
  const Composer = ctx.GetService("Composer")

  // Global and kept across windows and restarts: whether the header button shows, and saved/blocked packages.
  const header = Store.Value("header", true)
  const listsStore = Store.Value("lists", { favorites: [], hidden: [] })
  const changed = ctx.CreateSignal()

  const shared = {
    changed,
    I18n,
    Server,
    Dialog,
    Store,
    System,
    Layout,
    Composer,
    header,
    listsStore,
  }

  // A store change in another window, or a language switch, redraws what this window shows.
  header.Changed.Connect(() => changed.Fire())
  listsStore.Changed.Connect(() => changed.Fire())
  I18n.Changed.Connect(() => changed.Fire())

  registerMarket(ctx, shared)
  registerToggle(ctx, shared)
})
