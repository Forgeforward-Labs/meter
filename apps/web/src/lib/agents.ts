/**
 * Agent presets and reply languages for the console. An agent is a system prompt
 * plus a preferred model; every agent shares the session's one payment channel.
 * The system prompt is sent with each request, so it is metered as prompt tokens
 * like everything else.
 */

export interface Agent {
  id: string
  name: string
  blurb: string
  system: string
  /** substrings of model ids to prefer, in order; falls back to the current model */
  prefer: string[]
  /** starter prompts shown on an empty chat */
  suggestions: string[]
}

export const AGENTS: Agent[] = [
  {
    id: 'assistant',
    name: 'Assistant',
    blurb: 'General questions, short answers',
    system: 'You are a helpful assistant. Answer clearly and concisely. Use Markdown when it helps readability.',
    prefer: [],
    suggestions: ['How does the payment channel work?', 'What does this cost per token?', 'Why build this on Stellar?'],
  },
  {
    id: 'coder',
    name: 'Coder',
    blurb: 'Working code with a short explanation',
    system:
      'You are a senior software engineer. Give correct, working code in fenced code blocks with a language tag, then a short explanation of how it works. Prefer simple, idiomatic solutions.',
    prefer: ['coder', 'lfm', 'qwen'],
    suggestions: ['Reverse a linked list in JavaScript', 'Write a debounce function in TypeScript', 'Explain this regex: ^\\d{3}-\\d{4}$'],
  },
  {
    id: 'tutor',
    name: 'Tutor',
    blurb: 'Step-by-step explanations for beginners',
    system:
      'You are a patient tutor. Explain step by step in plain words for a beginner, use one small concrete example, and finish with a one-sentence summary.',
    prefer: [],
    suggestions: ['What is a blockchain?', 'Explain recursion with an example', 'How does public-key cryptography work?'],
  },
  {
    id: 'stellar',
    name: 'Stellar guide',
    blurb: 'Payment channels, Soroban and Meter',
    system:
      'You explain Stellar, Soroban smart contracts and payment channels. Meter, the app you run in, charges per token: the user deposits XLM into a one-way payment channel once, signs cumulative commitments off-chain as tokens stream, and the gateway settles with one close transaction. Be accurate and say when you are unsure.',
    prefer: [],
    suggestions: ['What is a one-way payment channel?', 'How does Soroban differ from Ethereum contracts?', 'Why settle with one transaction?'],
  },
]

export interface Language {
  id: string
  /** shown in the picker, in the language itself */
  label: string
  /** English name used in the instruction to the model */
  name: string
}

export const AUTO_LANGUAGE = 'auto'

export const LANGUAGES: Language[] = [
  { id: AUTO_LANGUAGE, label: 'Match my message', name: '' },
  { id: 'en', label: 'English', name: 'English' },
  { id: 'es', label: 'Español', name: 'Spanish' },
  { id: 'fr', label: 'Français', name: 'French' },
  { id: 'de', label: 'Deutsch', name: 'German' },
  { id: 'pt', label: 'Português', name: 'Portuguese' },
  { id: 'it', label: 'Italiano', name: 'Italian' },
  { id: 'zh', label: '中文', name: 'Simplified Chinese' },
  { id: 'ja', label: '日本語', name: 'Japanese' },
  { id: 'ko', label: '한국어', name: 'Korean' },
  { id: 'ar', label: 'العربية', name: 'Arabic' },
  { id: 'hi', label: 'हिन्दी', name: 'Hindi' },
  { id: 'yo', label: 'Yorùbá', name: 'Yoruba' },
  { id: 'sw', label: 'Kiswahili', name: 'Swahili' },
]

/** The browser's language when we list it, else English (small models drift otherwise). */
export function defaultLanguage(): string {
  const tag = (globalThis.navigator?.language ?? 'en').slice(0, 2).toLowerCase()
  return LANGUAGES.some((l) => l.id === tag) ? tag : 'en'
}

/**
 * The system prompt for an agent and reply language. Small models (qwen2.5:0.5b)
 * drift into Chinese unless the language is stated firmly, so it is stated as a rule.
 */
export function systemPrompt(agent: Agent, languageId: string): string {
  const lang = LANGUAGES.find((l) => l.id === languageId)
  const rule =
    !lang || lang.id === AUTO_LANGUAGE
      ? 'Always reply in the same language as the user\'s latest message.'
      : `Always reply in ${lang.name}, even if the user or earlier messages use another language, unless the user explicitly asks for a different language.`
  return `${agent.system}\n\n${rule}`
}

/**
 * A short reminder added to the outgoing user message (not shown in the chat).
 * Measured on qwen2.5:0.5b: the system rule alone gave 0/10 Spanish replies to
 * English questions; with this reminder, 10/10.
 */
export function languageReminder(languageId: string): string {
  const lang = LANGUAGES.find((l) => l.id === languageId)
  return !lang || lang.id === AUTO_LANGUAGE ? '' : `\n\n(Reply in ${lang.name}.)`
}

/** The agent's preferred model among those the gateway offers. */
export function preferredModel(agent: Agent, models: string[], current: string): string {
  for (const p of agent.prefer) {
    const hit = models.find((m) => m.toLowerCase().includes(p))
    if (hit) return hit
  }
  return models.includes(current) ? current : (models[0] ?? current)
}
