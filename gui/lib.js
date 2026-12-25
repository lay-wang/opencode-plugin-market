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

/** Splits text into plain/matched segments for `ui.rich`; no tokens or no hit returns one plain segment. */
const highlightSegments = (text, query) => {
  const value = String(text ?? "")
  const tokens = [...new Set(String(query ?? "").trim().split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!value || !tokens.length) return [{ text: value, match: false }]
  const pattern = new RegExp(tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi")
  const out = []
  let last = 0
  for (const match of value.matchAll(pattern)) {
    if (match.index > last) out.push({ text: value.slice(last, match.index), match: false })
    out.push({ text: match[0], match: true })
    last = match.index + match[0].length
  }
  if (last < value.length) out.push({ text: value.slice(last), match: false })
  return out.length ? out : [{ text: value, match: false }]
}

module.exports = { rpc, compact, errorText, messageOf, highlightSegments }
