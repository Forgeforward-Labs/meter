/**
 * Agent presets and reply languages for the console. An agent is a system prompt
 * plus a preferred model; every agent shares the session's one payment channel.
 * The system prompt is sent with each request, so it is metered as prompt tokens
 * like everything else.
 */

import { fromBaseUnits } from '@meter/protocol'

export interface Agent {
  id: string
  name: string
  blurb: string
  system: string
  /** substrings of model ids to prefer, in order; falls back to the current model */
  prefer: string[]
  /** starter prompts shown on an empty chat */
  suggestions: string[]
  /** gets Meter's ready answers and the live price (its starter questions are about Meter) */
  knowsMeter?: boolean
}

/**
 * What the model should know about the app it runs in. qwen2.5:0.5b invents answers
 * about Meter from loose facts (one answered about PayPal, another said the gateway
 * keeps the rest of the deposit), but it repeats a ready answer well. So each starter
 * question about Meter comes with its answer, and the live price is passed in.
 */
const METER_ANSWERS = `You run inside Meter, an OpenAI-compatible AI gateway on the Stellar testnet that charges per token. When the user asks one of these questions, or the same thing in other words, give this answer in your own words and keep every fact. Never contradict these facts. Reply with the answer only: do not start with "A:" or repeat the question.

Q: How does the payment channel work?
A: You deposit once (in XLM or USDC, whichever the gateway bills in) into a one-way payment channel, a small Soroban smart contract on Stellar (transaction 1). While an answer streams, your client counts the tokens it receives and signs an off-chain commitment for the running total, with no fee and no wait. The gateway never runs more than one credit window ahead of your last signature. When you close, one transaction pays the gateway the highest amount you signed and returns the rest of the deposit to you (transaction 2).

Q: Why build this on Stellar?
A: Fees are a fraction of a cent and transactions settle in about 5 seconds, so opening and closing a channel is cheap and quick. Soroban contracts hold the deposit, so neither side has to trust the other: the gateway can only claim what you signed, and you can always get the rest back.

Q: What is a one-way payment channel?
A: A contract that holds a deposit from one payer for one payee. The payer signs growing amounts off-chain; the payee can settle once with the latest signature, and whatever was not signed for goes back to the payer.

Q: How does Soroban differ from Ethereum contracts?
A: Soroban contracts are usually written in Rust and compiled to WebAssembly, while Ethereum contracts are usually written in Solidity for the EVM. Soroban fees are paid in XLM, are small and are worked out by simulating the transaction before it is sent. Contract data on Soroban has a time to live and must be extended to stay live, and Stellar settles a transaction in about 5 seconds.

Q: Why settle with one transaction?
A: Paying per token on-chain would need a transaction every few milliseconds. With a channel, thousands of tokens are paid for with signatures that cost nothing, and only the final amount goes on-chain.

Other facts: the client signs only while the gateway's token count stays within 2% or 8 tokens of its own; if the gateway over-reports, the client stops paying and closes the channel. If a gateway never closes a channel, the depositor can reclaim the money alone through the contract's refund path after a waiting period.`

/** The selected model's real price, so "what does this cost?" gets the right numbers. */
export interface PriceContext {
  model: string
  priceIn1k: bigint
  priceOut1k: bigint
  /** XLM or USDC */
  unit: string
}

function priceAnswer(p: PriceContext): string {
  return `Q: What does this cost per token?
A: You are using ${p.model}. It costs ${fromBaseUnits(p.priceIn1k)} ${p.unit} per 1,000 prompt tokens and ${fromBaseUnits(p.priceOut1k)} ${p.unit} per 1,000 completion tokens. You pay only for the tokens actually used, and whatever is left of your deposit comes back when the channel closes.`
}

export const AGENTS: Agent[] = [
  {
    id: 'assistant',
    name: 'Assistant',
    blurb: 'General questions, short answers',
    system: 'You are a helpful assistant. Answer clearly and concisely. Use Markdown when it helps readability.',
    prefer: [],
    suggestions: ['How does the payment channel work?', 'What does this cost per token?', 'Why build this on Stellar?'],
    knowsMeter: true,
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
      'You explain Stellar, Soroban smart contracts and payment channels. Be accurate and say when you are unsure.',
    prefer: [],
    suggestions: ['What is a one-way payment channel?', 'How does Soroban differ from Ethereum contracts?', 'Why settle with one transaction?'],
    knowsMeter: true,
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
export function systemPrompt(agent: Agent, languageId: string, price?: PriceContext): string {
  const lang = LANGUAGES.find((l) => l.id === languageId)
  const rule =
    !lang || lang.id === AUTO_LANGUAGE
      ? 'Always reply in the same language as the user\'s latest message.'
      : `Always reply in ${lang.name}, even if the user or earlier messages use another language, unless the user explicitly asks for a different language.`
  const about = agent.knowsMeter ? `\n\n${METER_ANSWERS}${price ? `\n\n${priceAnswer(price)}` : ''}` : ''
  return `${agent.system}${about}\n\n${rule}`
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
