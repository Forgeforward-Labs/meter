import { claudeEnabled, type Config, type ModelConfig } from '../config'
import { ClaudeBackend } from './claude'
import { MockBackend } from './mock'
import { OpenAICompatibleBackend } from './openai'
import type { Backend } from './types'

export type Backends = Partial<Record<NonNullable<ModelConfig['backend']>, Backend>> & { default: Backend }

/** One backend per configured upstream; `default` is MODEL_BACKEND for models that name none. */
export function createBackends(cfg: Config): Backends {
  const mock = new MockBackend(cfg.MOCK_TOKEN_MS)
  return {
    default: cfg.MODEL_BACKEND === 'openai' ? new OpenAICompatibleBackend(cfg.UPSTREAM_BASE_URL, cfg.UPSTREAM_API_KEY) : mock,
    mock,
    ollama: new OpenAICompatibleBackend(cfg.OLLAMA_BASE_URL, undefined, 'ollama'),
    ...(cfg.OPENROUTER_API_KEY
      ? { openrouter: new OpenAICompatibleBackend(cfg.OPENROUTER_BASE_URL, cfg.OPENROUTER_API_KEY, 'openrouter', { 'X-Title': 'Meter' }) }
      : {}),
    ...(claudeEnabled(cfg) ? { claude: new ClaudeBackend(cfg.ANTHROPIC_API_KEY) } : {}),
  }
}

export function backendFor(backends: Backends, model: ModelConfig | undefined): Backend {
  const b = model?.backend ? backends[model.backend] : backends.default
  if (!b) throw new Error(`model ${model?.id} routes to backend "${model?.backend}", which is not configured`)
  return b
}
