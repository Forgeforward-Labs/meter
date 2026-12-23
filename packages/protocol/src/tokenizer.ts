import { decode, encode } from 'gpt-tokenizer'

/**
 * One tokenizer for gateway and SDK so counts match exactly.
 * Completion tokens are counted per streamed delta and summed, which both
 * sides can do without buffering the whole answer.
 */
export function countTokens(text: string): number {
  return text.length === 0 ? 0 : encode(text).length
}

export interface ChatMessageLike {
  role: string
  content?: unknown
}

function textOf(content: unknown): string {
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
  return encode(text).map((id) => decode([id]))
}
