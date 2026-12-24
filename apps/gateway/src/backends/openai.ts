import type { Backend, GenerateParams } from './types'

/** Any OpenAI-compatible upstream (OpenRouter, Ollama, vLLM...). Billing never trusts upstream usage. */
export class OpenAICompatibleBackend implements Backend {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string | undefined,
    readonly name = 'openai',
    private readonly extraHeaders: Record<string, string> = {},
  ) {}

  async *generate(p: GenerateParams): AsyncGenerator<string, 'stop' | 'length', void> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      signal: p.signal,
      headers: { 'content-type': 'application/json', ...this.extraHeaders, ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
      body: JSON.stringify({
        model: p.upstreamModel ?? p.model,
        messages: p.messages,
        stream: true,
        ...(p.maxTokens ? { max_tokens: p.maxTokens } : {}),
        ...(p.temperature !== undefined ? { temperature: p.temperature } : {}),
      }),
    })
    if (!res.ok || !res.body) throw new Error(`upstream ${res.status}: ${await res.text().catch(() => '')}`)
    let finish: 'stop' | 'length' = 'stop'
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') return finish
        const chunk = JSON.parse(data) as { choices?: { delta?: { content?: string }; finish_reason?: string | null }[] }
        const choice = chunk.choices?.[0]
        if (choice?.finish_reason === 'length') finish = 'length'
        const text = choice?.delta?.content
        if (text) yield text
      }
    }
    return finish
  }
}
