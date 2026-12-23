import { describe, expect, it } from 'vitest'
import { ConfigSchema, DEFAULT_MODELS, loadModels } from '../src/config'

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
