// Host helpers shared by the GUI halves. Matching and version checks live on the server so there is one implementation.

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

const compact = (value) =>
  value >= 1000000 ? `${(value / 1000000).toFixed(1)}m` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)

/** Server errors are `err.*` keys; anything else is raw CLI output and is shown as it came. */
const errorText = (text, T) => {
  if (!text.startsWith("err.")) return text
  const [key, ...rest] = text.split(" ")
  return [T(key), ...rest].join(" ")
}

const messageOf = (error) => (error && typeof error === "object" && "message" in error ? String(error.message) : String(error))

module.exports = { rpc, compact, errorText, messageOf }
