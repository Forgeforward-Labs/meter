export interface ChatMessage {
  role: string
  content?: unknown
  [k: string]: unknown
}

export interface GenerateParams {
  model: string
  /** model id sent upstream (openai backend) */
  upstreamModel?: string | undefined
  messages: ChatMessage[]
  maxTokens?: number | undefined
  temperature?: number | undefined
  signal: AbortSignal
}

export interface Backend {
  readonly name: string
  /** Yields text deltas. Returns the natural finish reason when it runs out. */
  generate(p: GenerateParams): AsyncGenerator<string, 'stop' | 'length', void>
}
