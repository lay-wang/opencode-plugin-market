import { Rpc } from "@opencode/plugin/rpc"

const nullable = (type: "string" | "number") => ({ anyOf: [{ type }, { type: "null" }] })

const Entry = {
  type: "object",
  properties: {
    name: { type: "string" },
    title: { type: "string" },
    version: { type: "string" },
    owner: { type: "string" },
    avatar: nullable("string"),
    description: { type: "string" },
    descriptionZh: { type: "string" },
    stars: { type: "number" },
    downloads: { type: "number" },
    score: { type: "number" },
    category: { type: "string" },
    label: { type: "string" },
    labelZh: { type: "string" },
    opencode: nullable("string"),
    surfaces: { type: "array", items: { type: "string" } },
    tuiOnly: { type: "boolean" },
    health: { type: "string" },
    pushedAt: { type: "number" },
    keywords: { type: "string" },
    installed: { type: "boolean" },
    offCatalog: { type: "boolean" },
  },
  required: [
    "name",
    "title",
    "version",
    "owner",
    "avatar",
    "description",
    "descriptionZh",
    "stars",
    "downloads",
    "score",
    "category",
    "label",
    "labelZh",
    "opencode",
    "surfaces",
    "tuiOnly",
    "health",
    "pushedAt",
    "keywords",
    "installed",
  ],
  additionalProperties: false,
} as const

const Result = {
  type: "object",
  properties: { ok: { type: "boolean" }, error: nullable("string") },
  required: ["ok", "error"],
  additionalProperties: false,
} as const

const Job = {
  type: "object",
  properties: { state: { type: "string" }, ok: { type: "boolean" }, error: nullable("string"), restart: { type: "boolean" } },
  required: ["state", "ok", "error"],
  additionalProperties: false,
} as const

const NpmHit = {
  type: "object",
  properties: {
    name: { type: "string" },
    version: nullable("string"),
    description: { type: "string" },
    repo: nullable("string"),
    tuiOnly: { type: "boolean" },
    installed: { type: "boolean" },
    downloads: { type: "number" },
    stars: { type: "number" },
  },
  required: ["name", "version", "description", "repo", "tuiOnly", "installed", "downloads", "stars"],
  additionalProperties: false,
} as const

const Preview = {
  type: "object",
  properties: { name: { type: "string" }, images: { type: "array", items: { type: "string" } } },
  required: ["name", "images"],
  additionalProperties: false,
} as const

const Name = {
  type: "object",
  properties: { name: { type: "string" } },
  required: ["name"],
  additionalProperties: false,
} as const

const Installed = {
  type: "object",
  properties: {
    name: { type: "string" },
    current: nullable("string"),
    latest: nullable("string"),
    repo: nullable("string"),
    pending: { type: "boolean" },
  },
  required: ["name", "current", "latest", "repo", "pending"],
  additionalProperties: false,
} as const

const ToggleRow = {
  type: "object",
  properties: {
    id: { type: "string" },
    spec: { type: "string" },
    label: { type: "string" },
    version: { anyOf: [{ type: "string" }, { type: "null" }] },
    description: { type: "string" },
    enabled: { type: "boolean" },
    status: { type: "string" },
    error: { anyOf: [{ type: "string" }, { type: "null" }] },
    toggleable: { type: "boolean" },
  },
  required: ["id", "spec", "label", "version", "description", "enabled", "status", "error", "toggleable"],
  additionalProperties: false,
} as const

const SkillRow = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    description: { type: "string" },
    source: { type: "string" },
  },
  required: ["id", "name", "description", "source"],
  additionalProperties: false,
} as const

export const Market = Rpc.define({
  id: "plugin-market",
  methods: {
    market: {
      input: {
        type: "object",
        properties: {
          query: { type: "string" },
          installed: { type: "boolean" },
          category: nullable("string"),
          health: nullable("string"),
          opencode: nullable("string"),
          days: nullable("number"),
          minStars: nullable("number"),
          sort: { type: "string" },
          dir: { type: "string" },
          hidden: { type: "array", items: { type: "string" } },
          only: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] },
          offset: { type: "number" },
          limit: { type: "number" },
          refresh: { type: "boolean" },
        },
        required: ["query", "installed", "category", "health", "opencode", "days", "minStars", "sort", "dir", "hidden", "only", "offset", "limit", "refresh"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          at: { type: "number" },
          total: { type: "number" },
          items: { type: "array", items: Entry },
          categories: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                label: { type: "string" },
                labelZh: { type: "string" },
                count: { type: "number" },
              },
              required: ["id", "label", "labelZh", "count"],
              additionalProperties: false,
            },
          },
          counts: {
            type: "object",
            properties: {
              health: {
                type: "object",
                properties: { ok: { type: "number" }, warn: { type: "number" }, danger: { type: "number" } },
                required: ["ok", "warn", "danger"],
                additionalProperties: false,
              },
              opencode: {
                type: "object",
                properties: { v2: { type: "number" }, v1: { type: "number" }, none: { type: "number" } },
                required: ["v2", "v1", "none"],
                additionalProperties: false,
              },
              host: {
                type: "object",
                properties: { tui: { type: "number" } },
                required: ["tui"],
                additionalProperties: false,
              },
              days: {
                type: "object",
                properties: {
                  d1: { type: "number" },
                  d7: { type: "number" },
                  d30: { type: "number" },
                  d90: { type: "number" },
                  d365: { type: "number" },
                },
                required: ["d1", "d7", "d30", "d90", "d365"],
                additionalProperties: false,
              },
              stars: {
                type: "object",
                properties: { s10: { type: "number" }, s100: { type: "number" }, s1000: { type: "number" } },
                required: ["s10", "s100", "s1000"],
                additionalProperties: false,
              },
            },
            required: ["health", "opencode", "host", "days", "stars"],
            additionalProperties: false,
          },
        },
        required: ["at", "total", "items", "categories", "counts"],
        additionalProperties: false,
      },
    },
    install: { input: Name, output: Result },
    uninstall: { input: Name, output: Result },
    updates: {
      input: { type: "object", properties: {}, required: [], additionalProperties: false },
      output: {
        type: "object",
        properties: { items: { type: "array", items: Installed } },
        required: ["items"],
        additionalProperties: false,
      },
    },
    update: { input: Name, output: Result },
    toggles: {
      input: { type: "object", properties: {}, required: [], additionalProperties: false },
      output: {
        type: "object",
        properties: {
          plugins: { type: "array", items: ToggleRow },
          skills: { type: "array", items: SkillRow },
        },
        required: ["plugins", "skills"],
        additionalProperties: false,
      },
    },
    setEnabled: {
      input: {
        type: "object",
        properties: { id: { type: "string" }, enabled: { type: "boolean" } },
        required: ["id", "enabled"],
        additionalProperties: false,
      },
      output: Result,
    },
    removeSpec: {
      input: {
        type: "object",
        properties: { spec: { type: "string" }, id: { type: "string" } },
        required: ["spec", "id"],
        additionalProperties: false,
      },
      output: Result,
    },
    npmSearch: {
      input: {
        type: "object",
        properties: { query: { type: "string" }, limit: { type: "number" }, offset: { type: "number" } },
        required: ["query", "limit", "offset"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { items: { type: "array", items: NpmHit }, total: { type: "number" } },
        required: ["items", "total"],
        additionalProperties: false,
      },
    },
    previews: {
      input: {
        type: "object",
        properties: { names: { type: "array", items: { type: "string" } } },
        required: ["names"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { items: { type: "array", items: Preview } },
        required: ["items"],
        additionalProperties: false,
      },
    },
    job: { input: Name, output: Job },
  },
  events: {},
})
