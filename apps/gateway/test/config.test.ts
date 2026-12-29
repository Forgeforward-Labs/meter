import { describe, expect, it } from 'vitest'
import { ConfigSchema, DEFAULT_MODELS, DEFAULT_OPENROUTER_MODELS, detectOllamaModels, loadConfig, loadModels, providerStatus } from '../src/config'
import { toClaudeMessages } from '../src/backends/claude'
import { backendFor, createBackends } from '../src/backends'

describe('loadModels', () => {
  it('keeps default upstream names without UPSTREAM_MODEL', () => {
    expect(loadModels(ConfigSchema.parse({}))).toEqual(DEFAULT_MODELS)
  })
  it('UPSTREAM_MODEL points every model at one upstream (e.g. Ollama)', () => {
    const models = loadModels(ConfigSchema.parse({ UPSTREAM_MODEL: 'llama3.2:3b' }))
    expect(models.every((m) => m.upstream === 'llama3.2:3b')).toBe(true)
    expect(models[0]!.priceOut1k).toBe(DEFAULT_MODELS[0]!.priceOut1k)
  })
})

describe('model catalog', () => {
  it('builds one model per Ollama and OpenRouter upstream, each on its own backend', () => {
    const cfg = ConfigSchema.parse({ OLLAMA_MODELS: 'qwen2.5:0.5b, llama3.2:3b', OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_MODELS: 'google/gemma-4-31b-it:free' })
    const models = loadModels(cfg)
    expect(models.map((m) => [m.id, m.backend, m.upstream])).toEqual([
      ['ollama/qwen2.5:0.5b', 'ollama', 'qwen2.5:0.5b'],
      ['ollama/llama3.2:3b', 'ollama', 'llama3.2:3b'],
      ['openrouter/google/gemma-4-31b-it:free', 'openrouter', 'google/gemma-4-31b-it:free'],
      ['demo/meter-mock', 'mock', undefined],
    ])
    const backends = createBackends(cfg)
    expect(models.map((m) => backendFor(backends, m).name)).toEqual(['ollama', 'ollama', 'openrouter', 'mock'])
  })

  it('an OpenRouter key alone enables the default free models', () => {
    const models = loadModels(ConfigSchema.parse({ OPENROUTER_API_KEY: 'sk-or-test' }))
    expect(models.filter((m) => m.backend === 'openrouter').map((m) => m.upstream)).toEqual(DEFAULT_OPENROUTER_MODELS)
  })

  it('an Anthropic key enables Claude, priced above the free providers', () => {
    const cfg = ConfigSchema.parse({ ANTHROPIC_API_KEY: 'sk-ant-test' })
    const models = loadModels(cfg)
    const claude = models.find((m) => m.backend === 'claude')!
    expect(claude).toMatchObject({ id: 'claude/claude-opus-5-6', upstream: 'claude-opus-5-6' })
    expect(claude.priceOut1k).toBeGreaterThan(models.find((m) => m.backend === 'mock')!.priceOut1k)
    expect(backendFor(createBackends(cfg), claude).name).toBe('claude')
    expect(createBackends(ConfigSchema.parse({})).claude).toBeUndefined()
  })

  it('lists every provider, saying how to enable the ones that are off', () => {
    const ps = providerStatus(['ollama', 'mock'])
    expect(ps.map((p) => [p.id, p.enabled])).toEqual([['ollama', true], ['openrouter', false], ['claude', false], ['mock', true]])
    expect(ps.find((p) => p.id === 'claude')?.hint).toContain('ANTHROPIC_API_KEY')
  })

  it('finds the chat models a local Ollama has installed, and nothing when it is down', async () => {
    const real = globalThis.fetch
    try {
      globalThis.fetch = (async (url: string) => {
        expect(url).toBe('http://localhost:11434/api/tags')
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:0.5b' }, { name: 'nomic-embed-text:latest' }] }))
      }) as typeof fetch
      expect(await detectOllamaModels('http://localhost:11434/v1')).toEqual(['qwen2.5:0.5b'])
      globalThis.fetch = (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch
      expect(await detectOllamaModels('http://localhost:11434/v1')).toEqual([])
    } finally {
      globalThis.fetch = real
    }
  })

  it('maps chat history to the Messages API shape', () => {
    const out = toClaudeMessages([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
      { role: 'user', content: 'again' },
    ])
    expect(out).toEqual({ system: 'Be brief.', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: 'again' }] })
  })

  it('OpenRouter models without a key are a config error, and its backend stays off', () => {
    expect(() => loadConfig({ OPENROUTER_MODELS: 'x/y:free' })).toThrow('OPENROUTER_API_KEY')
    const backends = createBackends(ConfigSchema.parse({}))
    expect(backends.openrouter).toBeUndefined()
    expect(() => backendFor(backends, { id: 'openrouter/x', priceIn1k: 1n, priceOut1k: 1n, backend: 'openrouter' })).toThrow('not configured')
  })

  it('MODELS JSON can route each model to a backend', () => {
    const models = loadModels(ConfigSchema.parse({ MODELS: JSON.stringify([{ id: 'a', priceIn1k: '1', priceOut1k: '2', backend: 'ollama', upstream: 'q' }]) }))
    expect(models).toEqual([{ id: 'a', priceIn1k: 1n, priceOut1k: 2n, backend: 'ollama', upstream: 'q' }])
  })
})

describe('ASSET', () => {
  it('defaults to XLM and derives its contract', () => {
    const cfg = ConfigSchema.parse({})
    expect(cfg.ASSET).toEqual({ code: 'XLM' })
    expect(cfg.TOKEN_CONTRACT).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC')
  })
  it('USDC uses Circle\'s issuer and its contract on the network', () => {
    const cfg = ConfigSchema.parse({ ASSET: 'USDC' })
    expect(cfg.ASSET).toEqual({ code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' })
    expect(cfg.TOKEN_CONTRACT).toBe('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')
  })
  it('refuses a TOKEN_CONTRACT that is not the ASSET contract, and an unknown asset', () => {
    expect(() => ConfigSchema.parse({ ASSET: 'USDC', TOKEN_CONTRACT: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' })).toThrow('not the USDC contract')
    expect(ConfigSchema.parse({ TOKEN_CONTRACT: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' }).ASSET.code).toBe('XLM')
    expect(() => ConfigSchema.parse({ ASSET: 'DOGE' })).toThrow('CODE:ISSUER')
  })
  it('with several assets, prices in USDC unless ASSET says otherwise; one asset alone needs no rate', () => {
    const codes = (c: { ASSET: { code: string }; ASSETS: { code: string }[] }) => [c.ASSET.code, c.ASSETS.map((a) => a.code)]
    expect(codes(ConfigSchema.parse({ ASSETS: 'XLM,USDC' }))).toEqual(['USDC', ['USDC', 'XLM']])
    expect(codes(ConfigSchema.parse({ ASSETS: 'USDC,XLM' }))).toEqual(['USDC', ['USDC', 'XLM']])
    expect(codes(ConfigSchema.parse({ ASSETS: 'XLM,USDC', ASSET: 'XLM' }))).toEqual(['XLM', ['XLM', 'USDC']])
    expect(codes(ConfigSchema.parse({ ASSETS: 'XLM' }))).toEqual(['XLM', ['XLM']])
    expect(codes(ConfigSchema.parse({ ASSET: 'USDC' }))).toEqual(['USDC', ['USDC']])
    expect(ConfigSchema.parse({ ASSETS: 'XLM,USDC' }).TOKEN_CONTRACT).toBe('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')
    expect(() => ConfigSchema.parse({ ASSETS: 'XLM,USDC', ASSET: 'EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2' })).toThrow('must be one of ASSETS')
  })
})
