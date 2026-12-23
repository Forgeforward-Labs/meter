/**
 * Headless agent (DEMO-2): opens a channel, makes 3 paid completions through the
 * official OpenAI SDK, closes, and prints the transaction hashes and totals.
 *
 *   pnpm demo             # or `pnpm gateway` for local fake channels, in another terminal
 *   pnpm demo:agent
 *
 * Against a Stellar gateway it deploys a real channel funded by AGENT_SECRET_KEY (.env).
 */
import OpenAI from 'openai'
import { Keypair } from '@stellar/stellar-sdk'
import { fromBaseUnits } from '@meter/protocol'
import { MeterClient, devChannelOpener, stellarChannelOpener, type ChannelOpener } from '@meter/sdk'

const GATEWAY = process.env.METER_URL ?? 'http://localhost:8787'
const link = (kind: 'tx' | 'contract', id?: string | null) => (id ? `https://stellar.expert/explorer/testnet/${kind}/${id}` : 'n/a')

// Pick the channel opener from the gateway's discovery document at open time.
const opener: ChannelOpener = {
  open(p) {
    if (p.discovery.channelMode !== 'stellar') return devChannelOpener(GATEWAY).open(p)
    const secret = process.env.AGENT_SECRET_KEY
    if (!secret) throw new Error('AGENT_SECRET_KEY missing: run pnpm demo (or pnpm testnet:setup) first')
    return stellarChannelOpener({ funder: Keypair.fromSecret(secret), network: p.discovery.network }).open(p)
  },
}

const meter = new MeterClient({
  gatewayUrl: GATEWAY,
  opener,
  guard: {
    budget: 50_000_000n, // 5 XLM, the most this agent will ever sign
    maxPriceOut1k: 50_000n, // 0.005 XLM per 1k completion tokens
    payees: (process.env.METER_PAYEES ?? '').split(',').filter(Boolean),
  },
  onError: (e) => console.error('meter:', e.message),
})

const d = await meter.discover()
console.log(`gateway ${GATEWAY} · payee ${d.payee} · ${d.network} · channel mode ${d.channelMode}`)
const session = await meter.openSession({ deposit: 10_000_000n })
console.log(`opened ${session.sessionId} · channel ${session.channel} · deploy tx ${session.deployTx}`)
if (d.channelMode === 'stellar') console.log(`  ${link('tx', session.deployTx)}`)

// The only change from a plain OpenAI script: baseURL and fetch.
const ai = new OpenAI({ baseURL: `${GATEWAY}/v1`, apiKey: 'not-needed', fetch: meter.fetch })

for (const q of ['What is a payment channel?', 'How much does this cost?', 'Why Stellar?']) {
  const stream = await ai.chat.completions.create({ model: d.models[0]!.id, stream: true, messages: [{ role: 'user', content: q }] })
  process.stdout.write(`\n> ${q}\n`)
  for await (const chunk of stream) process.stdout.write(chunk.choices[0]?.delta?.content ?? '')
  const l = meter.ledger!
  process.stdout.write(`\n  [U=${fromBaseUnits(l.U)} S=${fromBaseUnits(l.S)} XLM · ${l.completionTokens} completion tokens]\n`)
}

const s = await meter.closeSession()
console.log(`\nsettled · close tx ${s.txHash} · paid ${fromBaseUnits(s.paid)} XLM · refunded ${fromBaseUnits(s.refunded)} XLM`)
if (d.channelMode === 'stellar') console.log(`  ${link('tx', s.txHash)}`)
