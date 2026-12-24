import Anthropic from '@anthropic-ai/sdk'
import type { Backend, ChatMessage, GenerateParams } from './types'

const text = (c: unknown): string =>
  typeof c === 'string'
    ? c
    : Array.isArray(c)
      ? c.map((p) => (p && typeof p === 'object' && 'text' in p && typeof p.text === 'string' ? p.text : '')).join('')
      : ''

/** OpenAI-style chat history to the Messages API: system turns become `system`, the rest alternate user/assistant. */
export function toClaudeMessages(messages: ChatMessage[]): { system: string | undefined; messages: Anthropic.Beta.BetaMessageParam[] } {
  const system = messages.filter((m) => m.role === 'system').map((m) => text(m.content)).filter(Boolean).join('\n\n')
  const turns: Anthropic.Beta.BetaMessageParam[] = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: text(m.content) }))
    .filter((m) => m.content)
  return { system: system || undefined, messages: turns }
}

/**
 * Claude through the official Anthropic SDK. Credentials come from the
 * environment (ANTHROPIC_API_KEY, or an `ant auth login` profile).
 * Billing never trusts upstream usage: Meter counts the streamed text itself.
 */
export class ClaudeBackend implements Backend {
  readonly name = 'claude'
  private readonly client: Anthropic

  constructor(apiKey?: string) {
    this.client = apiKey ? new Anthropic({ apiKey }) : new Anthropic()
  }

  async *generate(p: GenerateParams): AsyncGenerator<string, 'stop' | 'length', void> {
    const { system, messages } = toClaudeMessages(p.messages)
    const stream = this.client.beta.messages.stream(
      {
        model: p.upstreamModel ?? p.model,
        max_tokens: p.maxTokens ?? 16_000,
        ...(system ? { system } : {}),
        messages,
        // chat replies: low effort keeps latency and spend down; thinking stays adaptive
        output_config: { effort: 'low' },
        // on a policy decline, the API re-runs the request on a fallback model in the same call
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      { signal: p.signal },
    )
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta' && event.delta.text) yield event.delta.text
    }
    const final = await stream.finalMessage()
    return final.stop_reason === 'max_tokens' ? 'length' : 'stop'
  }
}
