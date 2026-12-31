/**
 * One tokenizer for gateway and SDK so counts match exactly.
 * Completion tokens are counted per streamed delta and summed, which both
 * sides can do without buffering the whole answer.
 *
 * The vocabulary is about 2 MB, so it is loaded on demand: call loadTokenizer()
 * once (the gateway at startup, the SDK when a session opens). Counting itself
 * stays synchronous because it runs on every streamed chunk.
 */
type Tokenizer = Pick<typeof import('gpt-tokenizer'), 'encode' | 'decode'>

let tokenizer: Tokenizer | null = null
let loading: Promise<void> | null = null

/** Load the tokenizer vocabulary. Idempotent; concurrent calls share one load. */
export function loadTokenizer(): Promise<void> {
  if (tokenizer) return Promise.resolve()
  loading ??= import('gpt-tokenizer')
    .then((m) => {
      tokenizer = { encode: m.encode, decode: m.decode }
    })
    .catch((e: unknown) => {
      loading = null
      throw e
    })
  return loading
}

export function isTokenizerLoaded(): boolean {
  return tokenizer !== null
}

function tk(): Tokenizer {
  if (!tokenizer) throw new Error('tokenizer not loaded: await loadTokenizer() first')
  return tokenizer
}

export function countTokens(text: string): number {
  return text.length === 0 ? 0 : tk().encode(text).length
}

export interface ChatMessageLike {
  role: string
  content?: unknown
}

/** The text of a chat message's content: a string, or the text parts of an array. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === 'object' && 'text' in p && typeof p.text === 'string' ? p.text : ''))
      .join('')
  }
  return ''
}

/** Prompt tokens: sum of each message's text tokens plus 4 per message for role framing. */
export function countPromptTokens(messages: readonly ChatMessageLike[]): number {
  let n = 0
  for (const m of messages) n += 4 + countTokens(textOf(m.content))
  return n
}

/** Split text into one string per token (used by the mock model to stream token by token). */
export function splitTokens(text: string): string[] {
  const t = tk()
  return t.encode(text).map((id) => t.decode([id]))
}
