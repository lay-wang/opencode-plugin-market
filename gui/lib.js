// Pure helpers shared by the GUI half. Kept free of host objects so the logic stays small and predictable.

const rpcOutput = (json) => {
  if (json && typeof json === "object") {
    if (json.data && typeof json.data === "object" && json.data.output !== undefined) return json.data.output
    if (json.output !== undefined) return json.output
  }
  return json
}

/** Calls one method on this plugin's server half; resolves with the RPC output or throws with its message. */
const rpc = async (Server, method, input) => {
  const res = await Server.RpcAsync("plugin-market", method, input, { server: "local" })
  if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`)
  return rpcOutput(res.json)
}

const scopeOf = (name) => (name.startsWith("@") ? name.split("/")[0] : "")
const core = (name) => name.replace(/^@[^/]+\//, "").replace(/^opencode-/, "")

/** Two names for the same package: identical, or the same scope with the same name once `opencode-` is dropped. */
const samePackage = (a, b) => a === b || (scopeOf(a) === scopeOf(b) && core(a) === core(b))

const parts = (version) => version.split(/[.+-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : 0))

/** True when `latest` is ahead of `current`. Unparsable parts count as 0, so a pre-release is not newer. */
const newer = (latest, current) => {
  const a = parts(latest)
  const b = parts(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0)
    if (delta !== 0) return delta > 0
  }
  return false
}

const compact = (value) =>
  value >= 1000000 ? `${(value / 1000000).toFixed(1)}m` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)

/** Server errors are `err.*` keys; anything else is raw CLI output and is shown as it came. */
const errorText = (text, T) => {
  if (!text.startsWith("err.")) return text
  const [key, ...rest] = text.split(" ")
  return [T(key), ...rest].join(" ")
}

const messageOf = (error) => (error && typeof error === "object" && "message" in error ? String(error.message) : String(error))

module.exports = { rpc, samePackage, newer, compact, errorText, messageOf }
