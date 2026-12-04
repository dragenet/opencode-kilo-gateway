import { describe, expect, it } from "vitest"
import type { KiloRawModel } from "../../src/models"
import { registerProvider, toV2Model, toV2Variants } from "../../src/v2/provider"
import type { KiloAuth, KiloState } from "../../src/v2/state"

const rawModel: KiloRawModel = {
  id: "z-ai/glm-5.1",
  name: "GLM 5.1",
  context_length: 160_000,
  max_completion_tokens: 8_000,
  pricing: {
    prompt: "0.000002",
    completion: "0.000010",
    input_cache_read: "0.0000005",
    input_cache_write: "0.000003",
  },
  architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
  supported_parameters: ["tools"],
}

type Callback = (e: any) => void

function fakeCtx() {
  const transforms: Callback[] = []
  const hooks: { name: string; cb: Callback; options?: unknown }[] = []
  const ctx = {
    provider: {
      transform: async (cb: Callback) => {
        transforms.push(cb)
        return { dispose: async () => {} }
      },
    },
    session: {
      hook: async (name: string, cb: Callback, options?: unknown) => {
        hooks.push({ name, cb, options })
        return { dispose: async () => {} }
      },
    },
  }
  return { ctx: ctx as any, transforms, hooks }
}

function runTransform(cb: Callback) {
  const provider = { settings: { keep: 1 } as Record<string, unknown>, headers: { "X-Existing": "1" } as Record<string, string> }
  const updates: string[] = []
  const sets: { providerID: string; models: any[] }[] = []
  const editor = {
    update: (id: string, fn: (p: typeof provider) => void) => {
      updates.push(id)
      fn(provider)
    },
    models: {
      set: (providerID: string, models: any[]) => {
        sets.push({ providerID, models })
      },
    },
  }
  cb(editor)
  return { provider, updates, sets }
}

const credentialAuth = (patch: Partial<KiloAuth> = {}): KiloAuth => ({
  token: "tok",
  apiBase: "https://api.kilo.ai",
  embeddedBaseUrl: false,
  source: "credential",
  ...patch,
})

async function setup(state: KiloState) {
  const fake = fakeCtx()
  await registerProvider(fake.ctx, state)
  const hook = (name: string) => fake.hooks.find((h) => h.name === name)!
  return { ...fake, hook }
}

describe("toV2Model", () => {
  it("maps pricing per million and limits", () => {
    const model = toV2Model(rawModel)
    expect(model).toMatchObject({
      id: "z-ai/glm-5.1",
      modelID: "z-ai/glm-5.1",
      providerID: "kilo",
      name: "GLM 5.1",
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      limit: { context: 160_000, output: 8_000 },
      status: "active",
      enabled: true,
      variants: [],
      time: { released: 0 },
    })
    expect(model.cost).toHaveLength(1)
    expect(model.cost[0].input).toBeCloseTo(2)
    expect(model.cost[0].output).toBeCloseTo(10)
    expect(model.cost[0].cache.read).toBeCloseTo(0.5)
    expect(model.cost[0].cache.write).toBeCloseTo(3)
  })

  it("clamps negative prices to 0", () => {
    const model = toV2Model({ ...rawModel, pricing: { ...rawModel.pricing, prompt: "-1", completion: "-0.5" } })
    expect(model.cost[0].input).toBe(0)
    expect(model.cost[0].output).toBe(0)
    expect(model.cost[0].cache.read).toBeCloseTo(0.5)
  })

  it("produces integer limits", () => {
    const fractional = toV2Model({ ...rawModel, context_length: 128_000.5, max_completion_tokens: 4_000.7 })
    expect(Number.isInteger(fractional.limit.context)).toBe(true)
    expect(Number.isInteger(fractional.limit.output)).toBe(true)
    const missing = toV2Model({ ...rawModel, context_length: undefined as unknown as number, max_completion_tokens: undefined })
    expect(missing.limit).toEqual({ context: 0, output: 0 })
    const fallback = toV2Model({ ...rawModel, context_length: 128_000, max_completion_tokens: -5 })
    expect(fallback.limit).toEqual({ context: 128_000, output: 128_000 })
  })

  it("falls back to top_provider then context length for output limit", () => {
    const withTop = toV2Model({ ...rawModel, max_completion_tokens: null, top_provider: { max_completion_tokens: 4_000 } })
    expect(withTop.limit.output).toBe(4_000)
    const none = toV2Model({ ...rawModel, max_completion_tokens: undefined })
    expect(none.limit).toEqual({ context: 160_000, output: 160_000 })
  })

  it('maps Kilo "file" modality to pdf and de-duplicates', () => {
    const model = toV2Model({
      ...rawModel,
      architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text", "file", "pdf"] },
    })
    expect(model.capabilities.input).toEqual(["text", "image", "pdf"])
    expect(model.capabilities.output).toEqual(["text", "pdf"])
  })

  it("defaults modalities to text when empty and name to id", () => {
    const model = toV2Model({
      ...rawModel,
      name: undefined as unknown as string,
      architecture: { input_modalities: [], output_modalities: [] },
    })
    expect(model.name).toBe("z-ai/glm-5.1")
    expect(model.capabilities.input).toEqual(["text"])
    expect(model.capabilities.output).toEqual(["text"])
  })
})

const effortVariants = (level: string) => ({
  reasoning: { enabled: true, effort: level },
  verbosity: level,
})

const withVariants = (variants: unknown): KiloRawModel => ({ ...rawModel, opencode: { variants } })

const variantIds = (raw: KiloRawModel) => toV2Variants(raw).map((variant) => variant.id as string)

describe("toV2Variants", () => {
  const sonnet = withVariants({
    low: effortVariants("low"),
    medium: effortVariants("medium"),
    high: effortVariants("high"),
    xhigh: effortVariants("xhigh"),
    max: effortVariants("max"),
  })

  it("maps effort levels in order with their body", () => {
    expect(variantIds(sonnet)).toEqual(["low", "medium", "high", "xhigh", "max"])
    const high = toV2Variants(sonnet).find((variant) => variant.id === "high")
    expect(high?.body).toEqual({ reasoning: { enabled: true, effort: "high" }, verbosity: "high" })
  })

  it('maps the toggle-off name "instant" to "none"', () => {
    const toggle = withVariants({
      instant: { reasoning: { enabled: false, effort: "none" } },
      thinking: { reasoning: { enabled: true, effort: "high" } },
    })
    expect(variantIds(toggle)).toEqual(["none", "thinking"])
    expect(toV2Variants(toggle)[0].body).toEqual({ reasoning: { enabled: false, effort: "none" } })
  })

  it("lets an explicit none win over instant in either property order", () => {
    const instantFirst = withVariants({ instant: { from: "instant" }, none: { from: "none" } })
    expect(variantIds(instantFirst)).toEqual(["none"])
    expect(toV2Variants(instantFirst)[0].body).toEqual({ from: "none" })
    const noneFirst = withVariants({ none: { from: "none" }, instant: { from: "instant" } })
    expect(variantIds(noneFirst)).toEqual(["none"])
    expect(toV2Variants(noneFirst)[0].body).toEqual({ from: "none" })
  })

  it("still maps instant when the explicit none entry is unusable", () => {
    const badNone = withVariants({ none: null, instant: { from: "instant" } })
    expect(variantIds(badNone)).toEqual(["none"])
    expect(toV2Variants(badNone)[0].body).toEqual({ from: "instant" })
  })

  it("skips names that are empty, blank or contain #", () => {
    const names = withVariants({
      "#x": { a: 1 },
      "a#b": { a: 1 },
      "  ": { a: 1 },
      "": { a: 1 },
      " padded ": { a: 1 },
      High: { a: 1 },
    })
    expect(variantIds(names)).toEqual([" padded ", "High"])
  })

  it("maps a model with only thinking", () => {
    expect(variantIds(withVariants({ thinking: { reasoning: { enabled: true, effort: "high" } } }))).toEqual(["thinking"])
  })

  it("returns an empty list when the field is missing or not a map", () => {
    expect(toV2Variants(rawModel)).toEqual([])
    expect(toV2Variants({ ...rawModel, opencode: {} })).toEqual([])
    for (const malformedOpencode of [null, "x", 5, []]) {
      expect(toV2Variants({ ...rawModel, opencode: malformedOpencode })).toEqual([])
    }
    for (const malformed of [null, "x", [], 5, true]) {
      expect(toV2Variants(withVariants(malformed))).toEqual([])
    }
  })

  it("skips malformed entries and keeps the good ones", () => {
    const mixed = withVariants({
      broken: null,
      text: "high",
      list: [1, 2],
      number: 3,
      high: effortVariants("high"),
    })
    expect(variantIds(mixed)).toEqual(["high"])
  })

  it("skips only the bad entry beside a good entry", () => {
    expect(variantIds(withVariants({ low: effortVariants("low"), high: null }))).toEqual(["low"])
    expect(variantIds(withVariants({ low: "oops", high: effortVariants("high") }))).toEqual(["high"])
  })

  it("copies the body instead of sharing it with the raw model", () => {
    const originalFragment = effortVariants("high")
    const raw = withVariants({ high: originalFragment })
    const result = toV2Variants(raw)
    ;(result[0].body as Record<string, unknown>).verbosity = "mutated"
    expect(originalFragment.verbosity).toBe("high")
  })

  it("never throws on a hostile model", () => {
    expect(() => toV2Variants(null as unknown as KiloRawModel)).not.toThrow()
    expect(toV2Variants(null as unknown as KiloRawModel)).toEqual([])
  })
})

describe("toV2Model variants", () => {
  it("exposes variants on the model", () => {
    const model = toV2Model(withVariants({ high: effortVariants("high") }))
    expect(model.variants.map((variant) => variant.id as string)).toEqual(["high"])
  })

  it("still yields a valid model when opencode.variants is malformed", () => {
    for (const malformed of [null, "x", [], 5, { high: "oops" }]) {
      const model = toV2Model(withVariants(malformed))
      expect(model.variants).toEqual([])
      expect(model).toMatchObject({ id: "z-ai/glm-5.1", providerID: "kilo", enabled: true, status: "active" })
    }
  })

  it("maps a list of mixed good and bad models entirely", () => {
    const models: KiloRawModel[] = [
      rawModel,
      { ...rawModel, id: "bad/string", opencode: { variants: "x" } },
      { ...rawModel, id: "good/effort", opencode: { variants: { low: effortVariants("low"), high: effortVariants("high") } } },
      { ...rawModel, id: "bad/null-entry", opencode: { variants: { high: null } } },
      { ...rawModel, id: "bad/opencode", opencode: 5 },
    ]
    const mapped = models.map(toV2Model)
    expect(mapped.map((model) => model.id)).toEqual([
      "z-ai/glm-5.1",
      "bad/string",
      "good/effort",
      "bad/null-entry",
      "bad/opencode",
    ])
    expect(mapped.map((model) => model.variants.length)).toEqual([0, 0, 2, 0, 0])
  })

  describe("with a model whose opencode field throws on access", () => {
    const goodModel = (id: string): KiloRawModel => ({ ...withVariants({ high: effortVariants("high") }), id })
    const throwingModel = (): KiloRawModel =>
      Object.defineProperty({ ...rawModel, id: "bad/throwing" }, "opencode", {
        enumerable: true,
        get() {
          throw new Error("unreadable")
        },
      })

    it("gives only that model empty variants", () => {
      const mapped = [goodModel("good/first"), throwingModel(), goodModel("good/last")].map(toV2Model)
      expect(mapped.map((model) => model.id)).toEqual(["good/first", "bad/throwing", "good/last"])
      expect(mapped.map((model) => model.variants.length)).toEqual([1, 0, 1])
    })

    it("still registers the whole catalog through registerProvider", async () => {
      const models = [goodModel("good/first"), throwingModel(), goodModel("good/last")]
      const { transforms } = await setup({ orgOptions: [], models })
      const { sets } = runTransform(transforms[0])
      expect(sets).toHaveLength(1)
      expect(sets[0].providerID).toBe("kilo")
      expect(sets[0].models.map((model) => model.id)).toEqual(["good/first", "bad/throwing", "good/last"])
      expect(sets[0].models.map((model) => model.variants.length)).toEqual([1, 0, 1])
    })
  })
})

describe("provider.transform", () => {
  it("baseURL default", async () => {
    const { transforms } = await setup({ orgOptions: [] })
    const { provider, updates } = runTransform(transforms[0])
    expect(updates).toEqual(["kilo"])
    expect(provider.settings.baseURL).toBe("https://api.kilo.ai/api/openrouter")
    expect(provider.settings.keep).toBe(1)
    expect(provider.headers["X-Existing"]).toBe("1")
  })

  it("sets baseURL and headers on a provider without settings/headers", async () => {
    const { transforms } = await setup({ orgOptions: [] })
    const provider: Record<string, any> = {}
    transforms[0]({
      update: (_id: string, fn: (p: Record<string, any>) => void) => fn(provider),
      models: { set: () => {} },
    })
    expect(provider.settings.baseURL).toBe("https://api.kilo.ai/api/openrouter")
    expect(provider.headers["X-Title"]).toBe("Kilo Code")
  })

  it("baseURL embedded", async () => {
    const state: KiloState = {
      orgOptions: [],
      auth: credentialAuth({ apiBase: "https://gw.example", embeddedBaseUrl: true }),
    }
    const { transforms } = await setup(state)
    expect(runTransform(transforms[0]).provider.settings.baseURL).toBe("https://gw.example/api/openrouter")
  })

  it("baseURL from KILO_API_URL via state.auth.apiBase", async () => {
    const state: KiloState = { orgOptions: [], auth: credentialAuth({ apiBase: "https://self.hosted", source: "env" }) }
    const { transforms } = await setup(state)
    expect(runTransform(transforms[0]).provider.settings.baseURL).toBe("https://self.hosted/api/openrouter")
  })

  it("reads state at call time", async () => {
    const state: KiloState = { orgOptions: [] }
    const { transforms } = await setup(state)
    state.auth = credentialAuth({ apiBase: "https://later.example" })
    expect(runTransform(transforms[0]).provider.settings.baseURL).toBe("https://later.example/api/openrouter")
  })

  it("attribution headers set, no org header in provider headers", async () => {
    const state: KiloState = { orgOptions: [], auth: credentialAuth({ orgId: "org-1", orgName: "Org" }) }
    const { transforms } = await setup(state)
    const { provider } = runTransform(transforms[0])
    expect(provider.headers["X-KILOCODE-EDITORNAME"]).toBe("opencode-kilo-gateway/0.1.0")
    expect(provider.headers["User-Agent"]).toBe("opencode-kilo-gateway/0.1.0")
    expect(provider.headers["HTTP-Referer"]).toBe("https://kilo.ai/")
    expect(provider.headers["X-Title"]).toBe("Kilo Code")
    expect(provider.headers["X-Existing"]).toBe("1")
    expect(provider.headers["X-KiloCode-OrganizationId"]).toBeUndefined()
  })

  it("models.set only when state.models defined", async () => {
    const state: KiloState = { orgOptions: [] }
    const { transforms } = await setup(state)
    expect(runTransform(transforms[0]).sets).toEqual([])

    state.models = [rawModel]
    const { sets } = runTransform(transforms[0])
    expect(sets).toHaveLength(1)
    expect(sets[0].providerID).toBe("kilo")
    expect(sets[0].models.map((m) => m.id)).toEqual(["z-ai/glm-5.1"])

    state.models = []
    const empty = runTransform(transforms[0])
    expect(empty.sets).toEqual([{ providerID: "kilo", models: [] }])
  })

  it("replaying the transform twice yields the same result", async () => {
    const state: KiloState = { orgOptions: [], auth: credentialAuth(), models: [rawModel] }
    const { transforms } = await setup(state)
    const first = runTransform(transforms[0])
    const second = runTransform(transforms[0])
    expect(second).toEqual(first)
  })
})

describe("model.request hook", () => {
  const request = () => ({ headers: {} as Record<string, string> })

  it("adds org header", async () => {
    const { hook } = await setup({ orgOptions: [], auth: credentialAuth({ orgId: "org-1" }) })
    const e = request()
    hook("model.request").cb(e)
    expect(e.headers["X-KiloCode-OrganizationId"]).toBe("org-1")
  })

  it("no header for personal", async () => {
    const { hook } = await setup({ orgOptions: [], auth: credentialAuth() })
    const e = request()
    hook("model.request").cb(e)
    expect(e.headers).toEqual({})
  })

  it("no header without auth", async () => {
    const { hook } = await setup({ orgOptions: [] })
    const e = request()
    hook("model.request").cb(e)
    expect(e.headers).toEqual({})
  })

  it("env org", async () => {
    const { hook } = await setup({ orgOptions: [], auth: credentialAuth({ source: "env", orgId: "o" }) })
    const e = request()
    hook("model.request").cb(e)
    expect(e.headers["X-KiloCode-OrganizationId"]).toBe("o")
  })

  it("reads state at call time", async () => {
    const state: KiloState = { orgOptions: [] }
    const { hook } = await setup(state)
    state.auth = credentialAuth({ orgId: "late" })
    const e = request()
    hook("model.request").cb(e)
    expect(e.headers["X-KiloCode-OrganizationId"]).toBe("late")
  })
})

describe("http.request hook", () => {
  const make = () => ({
    request: new Request("https://gw.example/api/openrouter/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer prefixed-token" },
    }),
  })

  it("sets Authorization from the stripped token for embedded URL tokens", async () => {
    const { hook } = await setup({
      orgOptions: [],
      auth: credentialAuth({ token: "plain-token", embeddedBaseUrl: true, apiBase: "https://gw.example" }),
    })
    const e = make()
    hook("http.request").cb(e)
    expect(e.request.headers.get("authorization")).toBe("Bearer plain-token")
  })

  it("sets Authorization from the credential token for non-embedded tokens", async () => {
    const { hook } = await setup({ orgOptions: [], auth: credentialAuth({ token: "plain-token" }) })
    const e = make()
    hook("http.request").cb(e)
    expect(e.request.headers.get("authorization")).toBe("Bearer plain-token")
  })

  it("env key wins over the connection key injected by core", async () => {
    const { hook } = await setup({ orgOptions: [], auth: credentialAuth({ token: "env-key", source: "env" }) })
    const e = make()
    hook("http.request").cb(e)
    expect(e.request.headers.get("authorization")).toBe("Bearer env-key")
  })

  it("leaves Authorization alone without auth", async () => {
    const { hook } = await setup({ orgOptions: [] })
    const e = make()
    hook("http.request").cb(e)
    expect(e.request.headers.get("authorization")).toBe("Bearer prefixed-token")
  })
})

describe("http.response hook", () => {
  const creditsResponse = () =>
    new Response(
      JSON.stringify({
        error: {
          title: "Paid Model - Credits Required",
          message: "Add credits to continue, or switch to a free model",
          balance: 0,
          buyCreditsUrl: "https://app.kilo.ai/profile",
        },
        error_type: "usage_limit_exceeded",
      }),
      { status: 402, headers: { "content-type": "application/json" } },
    )

  it("rewrites the credits 402 through the registered hook", async () => {
    const { hook } = await setup({ orgOptions: [] })
    const event = { model: { id: "z-ai/glm-5.2" }, response: creditsResponse() }

    await hook("http.response").cb(event)

    const body = (await event.response.json()) as { error: { message: string } }
    expect(event.response.status).toBe(402)
    expect(body.error.message).toContain('"z-ai/glm-5.2"')
    expect(body.error.message).toContain("https://app.kilo.ai/profile")
  })
})

describe("registration", () => {
  it("hooks registered with { providerID: 'kilo' }", async () => {
    const { hooks, transforms } = await setup({ orgOptions: [] })
    expect(transforms).toHaveLength(1)
    expect(hooks.map((h) => h.name).sort()).toEqual(["http.request", "http.response", "model.request"])
    for (const h of hooks) expect(h.options).toEqual({ providerID: "kilo" })
  })
})
