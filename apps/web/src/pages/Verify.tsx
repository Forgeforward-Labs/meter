import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, CheckCircle2, CircleDashed, ExternalLink, FileUp, Loader2, Search, XCircle } from 'lucide-react'
import {
  Discovery,
  ReceiptBundle,
  SessionView,
  SignedReceipt,
  assetOf,
  auditReceipt,
  loadTokenizer,
  verifyReceiptSignature,
  type ReceiptCheck,
} from '@meter/protocol'
import { normalizeGatewayUrl } from '@meter/sdk/url'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Logo } from '@/sections/Nav'
import { gatewayUrl } from '@/lib/gateway'
import { clearHandedReceipt, handedReceipt } from '@/lib/receipt'
import { cn, fmtUnits, short } from '@/lib/utils'

const n = (x: number | bigint | string) => BigInt(x).toLocaleString('en-US')

function explorer(network: string, kind: 'tx' | 'contract' | 'account', id: string) {
  return `https://stellar.expert/explorer/${network === 'stellar:pubnet' ? 'public' : 'testnet'}/${kind}/${id}`
}

type Parsed = { ok: true; bundle: ReceiptBundle } | { ok: false; error: string } | null

function parse(raw: string): Parsed {
  if (!raw.trim()) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'This is not JSON. Paste a receipt file from the console, or the response of /v1/receipts/<id>.' }
  }
  const r = ReceiptBundle.safeParse(json)
  if (!r.success) return { ok: false, error: `Not a Meter receipt: ${r.error.issues.slice(0, 2).map((i) => `${i.path.join('.') || 'receipt'} ${i.message}`).join('; ')}` }
  return { ok: true, bundle: r.data }
}

interface SessionInfo {
  view: SessionView
  receipts: SignedReceipt[]
}

function Mark({ ok }: { ok: boolean | null }) {
  if (ok === null) return <CircleDashed className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="not checked" />
  return ok
    ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-signed" aria-label="passed" />
    : <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-label="failed" />
}

function CheckList({ checks }: { checks: ReceiptCheck[] }) {
  return (
    <ul className="space-y-3">
      {checks.map((c) => (
        <li key={c.id} className="flex gap-3">
          <Mark ok={c.ok} />
          <div className="min-w-0">
            <p className="text-sm font-medium">{c.label}</p>
            <p className="break-words text-[13px] text-muted-foreground">{c.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}

function Field({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-3 border-t border-border/60 py-1.5 first:border-t-0">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  )
}

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
      {children} <ExternalLink className="size-3" />
    </a>
  )
}

export default function Verify() {
  const [raw, setRaw] = useState(handedReceipt)
  const [answer, setAnswer] = useState('')
  const [lookup, setLookup] = useState('')
  const [lookupState, setLookupState] = useState<'idle' | 'busy' | string>('idle')
  const [tokenizer, setTokenizer] = useState(false)
  // each answer is kept with what it was fetched for, so a stale one is never shown
  const [disc, setDisc] = useState<{ gw: string; d: Discovery | 'error' } | null>(null)
  const [sess, setSess] = useState<{ key: string; s: SessionInfo | 'error' } | null>(null)
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    window.scrollTo(0, 0)
    clearHandedReceipt()
    loadTokenizer().then(() => setTokenizer(true), () => setTokenizer(false))
  }, [])

  const parsed = useMemo(() => parse(raw), [raw])
  const bundle = parsed?.ok ? parsed.bundle : null
  const gw = bundle?.gatewayUrl ? safeUrl(bundle.gatewayUrl) : gatewayUrl()
  const sessKey = bundle ? `${gw} ${bundle.receipt.session} ${bundle.receipt.request}` : ''
  const discovery = disc && disc.gw === gw ? disc.d : null
  const session = sess && sess.key === sessKey ? sess.s : null
  // a local-mode gateway runs a fake chain: nothing to look up on Stellar Expert
  const onChain = !!discovery && discovery !== 'error' && discovery.channelMode === 'stellar'

  // Ask the gateway who its payee is, and how the session this receipt belongs to ended.
  useEffect(() => {
    if (!bundle) return
    let live = true
    const sid = encodeURIComponent(bundle.receipt.session)
    void fetch(`${gw}/.well-known/meter`)
      .then(async (r) => Discovery.parse(await r.json()))
      .then((d) => live && setDisc({ gw, d }), () => live && setDisc({ gw, d: 'error' }))
    void Promise.all([
      fetch(`${gw}/v1/sessions/${sid}`).then(async (r) => SessionView.parse(await r.json())),
      fetch(`${gw}/v1/sessions/${sid}/receipts`).then(async (r) => (await r.json() as { receipts: unknown[] }).receipts.map((x) => SignedReceipt.parse(x))),
    ]).then(([view, receipts]) => live && setSess({ key: sessKey, s: { view, receipts } }), () => live && setSess({ key: sessKey, s: 'error' }))
    return () => { live = false }
  }, [sessKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const checks = useMemo(() => {
    if (!bundle || !tokenizer) return null
    const text = bundle.answer ?? (answer ? answer : undefined)
    const payee = discovery && discovery !== 'error' ? discovery.payee : undefined
    return auditReceipt({ ...bundle, ...(text !== undefined ? { answer: text } : {}) }, { payee })
  }, [bundle, answer, discovery, tokenizer])

  const r = bundle?.receipt
  const unit = useMemo(() => {
    if (!r || !discovery || discovery === 'error') return ''
    const a = discovery.assets?.find((x) => x.token === r.token)
    return a?.code ?? (discovery.token === r.token ? assetOf(discovery).code : '')
  }, [r, discovery])

  const sessionChecks = useMemo((): ReceiptCheck[] | null => {
    if (!r || !session || session === 'error') return null
    const list = session.receipts
    const i = list.findIndex((x) => x.receipt.request === r.request)
    const allSigned = list.every((x) => x.receipt.gateway === r.gateway && verifyReceiptSignature(x))
    let running = 0n
    let chained = true
    for (const x of list) {
      running += BigInt(x.receipt.cost)
      if (running !== BigInt(x.receipt.consumedAfter)) chained = false
    }
    const out: ReceiptCheck[] = [
      {
        id: 'signature',
        label: 'Every receipt in the session',
        ok: i >= 0 && allSigned && chained,
        detail: i < 0
          ? 'The gateway does not list this receipt under its session.'
          : `This is answer ${i + 1} of ${list.length}. ${allSigned ? 'All are signed by the same payee key' : 'Some are not signed by this key'}, and ${chained ? `their costs add up, one after another, to the running total of ${n(running)} base units` : 'their costs do not add up to the running totals they state'}.`,
      },
    ]
    const v = session.view
    if (v.status === 'closed' && v.paid !== null) {
      const paid = BigInt(v.paid)
      out.push({
        id: 'cost',
        label: 'Channel settled',
        ok: paid <= running,
        detail: paid === running
          ? `The close transaction paid the gateway ${n(paid)} base units, exactly what these receipts add up to, and refunded ${n(v.refunded ?? '0')}.`
          : paid < running
            ? `The close paid ${n(paid)}, less than the ${n(running)} the receipts add up to: the client signed for less than it used (for example, it stopped paying).`
            : `The close paid ${n(paid)}, more than the ${n(running)} these receipts account for.`,
      })
    }
    return out
  }, [r, session])

  const verdict = checks ? (checks.some((c) => c.ok === false) ? 'fail' : checks.some((c) => c.ok === null) ? 'partial' : 'pass') : null

  async function fetchById() {
    const id = lookup.trim()
    if (!id) return
    setLookupState('busy')
    try {
      const res = await fetch(`${gatewayUrl()}/v1/receipts/${encodeURIComponent(id)}`)
      if (!res.ok) throw new Error(res.status === 404 ? 'This gateway has no receipt with that id.' : `The gateway answered ${res.status}.`)
      const signed = SignedReceipt.parse(await res.json())
      setRaw(JSON.stringify({ ...signed, gatewayUrl: gatewayUrl() }, null, 2))
      setAnswer('')
      setLookupState('idle')
    } catch (e) {
      setLookupState(e instanceof Error ? e.message : 'Lookup failed.')
    }
  }

  async function onFile(f: File | undefined) {
    if (!f) return
    setRaw(await f.text())
    setAnswer('')
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <a href="#console" className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Back to the console">
            <ArrowLeft className="size-4" />
          </a>
          <Logo />
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">/ verify</span>
        </div>
        <Badge className="max-w-[50vw] truncate" title={gw}>{gw.replace(/^https?:\/\//, '')}</Badge>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-4 p-4 sm:p-6">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Verify a receipt</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            A Meter gateway signs a receipt for every answer with its payee key, the same key its channels pay out to.
            This page checks the signature, the answer and prompt it covers, the token counts and the arithmetic, all in your browser.
            The gateway is only asked who its payee is and how the session ended.
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <Card className="self-start">
            <CardHeader>
              <CardTitle className="text-base">Receipt</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <textarea
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
                spellCheck={false}
                placeholder='Paste a receipt: {"receipt": {…}, "signature": "…", "answer": "…"}'
                className="h-64 w-full resize-y rounded-md border border-border bg-muted/30 p-3 font-mono text-[12px] leading-relaxed outline-none focus:border-primary/60"
                aria-label="Receipt JSON"
              />
              <div className="flex flex-wrap gap-2">
                <input ref={file} type="file" accept="application/json,.json" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
                <Button size="sm" variant="outline" onClick={() => file.current?.click()}><FileUp /> Open a receipt file</Button>
                {raw && <Button size="sm" variant="ghost" onClick={() => { setRaw(''); setAnswer('') }}>Clear</Button>}
              </div>
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void fetchById() }}>
                <input
                  value={lookup}
                  onChange={(e) => setLookup(e.target.value)}
                  placeholder="or a request id: chatcmpl-…"
                  className="h-9 min-w-0 flex-1 rounded-md border border-border bg-card px-3 font-mono text-xs outline-none focus:border-primary/60"
                  aria-label="Request id"
                />
                <Button size="sm" variant="outline" type="submit" disabled={lookupState === 'busy'}>
                  {lookupState === 'busy' ? <Loader2 className="animate-spin" /> : <Search />} Look up
                </Button>
              </form>
              {lookupState !== 'idle' && lookupState !== 'busy' && <p className="text-[13px] text-danger">{lookupState}</p>}
              {parsed && !parsed.ok && <p className="text-[13px] text-danger">{parsed.error}</p>}
              {bundle && bundle.answer === undefined && (
                <div className="space-y-1.5">
                  <label htmlFor="answer" className="text-[13px] text-muted-foreground">This receipt has no answer text with it. Paste the answer to recount its tokens:</label>
                  <textarea
                    id="answer"
                    value={answer}
                    onChange={(e) => setAnswer(e.target.value)}
                    className="h-28 w-full resize-y rounded-md border border-border bg-muted/30 p-3 text-[13px] outline-none focus:border-primary/60"
                  />
                </div>
              )}
            </CardContent>
          </Card>

          <div className="space-y-4">
            {!bundle && (
              <Card>
                <CardContent className="py-10 text-center text-sm text-muted-foreground">
                  Open a receipt from the console (each answer's bill has a <span className="text-foreground">Verify receipt</span> link), load a saved file, or look one up by request id.
                </CardContent>
              </Card>
            )}
            {bundle && r && (
              <>
                <Card className={cn(verdict === 'fail' && 'border-danger/50', verdict === 'pass' && 'border-signed/40')}>
                  <CardHeader className="flex-row items-center justify-between gap-3 space-y-0">
                    <CardTitle className="text-base">Checks</CardTitle>
                    {verdict === null
                      ? <Badge><Loader2 className="size-3 animate-spin" /> loading the tokenizer</Badge>
                      : <Badge variant={verdict === 'pass' ? 'signed' : verdict === 'fail' ? 'danger' : 'default'}>{verdict === 'pass' ? 'everything checks out' : verdict === 'fail' ? 'something does not match' : 'valid so far, some text missing'}</Badge>}
                  </CardHeader>
                  <CardContent>
                    {checks && <CheckList checks={checks} />}
                    {discovery === 'error' && <p className="mt-3 text-[13px] text-muted-foreground">Could not reach {gw} to ask for its payee, so the signer is not compared with it.</p>}
                  </CardContent>
                </Card>

                {sessionChecks && (
                  <Card>
                    <CardHeader><CardTitle className="text-base">The session</CardTitle></CardHeader>
                    <CardContent className="space-y-3">
                      <CheckList checks={sessionChecks} />
                      {onChain && session && session !== 'error' && session.view.closeTx && (
                        <p className="text-[13px]"><Ext href={explorer(r.network, 'tx', session.view.closeTx)}>See the close transaction on Stellar Expert</Ext></p>
                      )}
                      {session && session !== 'error' && session.view.status !== 'closed' && (
                        <p className="text-[13px] text-muted-foreground">The session is still {session.view.status}; once it closes, its payout can be checked against these receipts.</p>
                      )}
                    </CardContent>
                  </Card>
                )}
                {session === 'error' && <p className="px-1 text-[13px] text-muted-foreground">The gateway did not return this receipt's session, so the session checks are skipped.</p>}

                <Card>
                  <CardHeader><CardTitle className="text-base">What the gateway signed</CardTitle></CardHeader>
                  <CardContent>
                    <dl className="font-mono text-[12px]">
                      <Field k="model">{r.model}</Field>
                      <Field k="tokens">{n(r.promptTokens)} prompt · {n(r.completionTokens)} completion</Field>
                      <Field k="prices / 1k">{n(r.priceIn1k)} in · {n(r.priceOut1k)} out</Field>
                      <Field k="charged">{n(r.cost)} base units{unit && <span className="text-muted-foreground"> = {fmtUnits(BigInt(r.cost), 7)} {unit}</span>}</Field>
                      <Field k="running total">{n(r.consumedAfter)}{unit && <span className="text-muted-foreground"> = {fmtUnits(BigInt(r.consumedAfter), 7)} {unit}</span>}</Field>
                      <Field k="finished">{r.finish} · {new Date(r.at).toLocaleString()}</Field>
                      <Field k="signer"><Ext href={explorer(r.network, 'account', r.gateway)}>{short(r.gateway, 8, 6)}</Ext></Field>
                      <Field k="channel">{onChain ? <Ext href={explorer(r.network, 'contract', r.channel)}>{short(r.channel, 8, 6)}</Ext> : <span title={r.channel}>{short(r.channel, 8, 6)} <span className="text-muted-foreground">(local chain)</span></span>}</Field>
                      <Field k="request">{r.request}</Field>
                      <Field k="answer sha256">{r.answerHash}</Field>
                      <Field k="prompt sha256">{r.promptHash}</Field>
                      <Field k="network">{r.network}</Field>
                    </dl>
                  </CardContent>
                </Card>
              </>
            )}
          </div>
        </div>
        <p className="pb-4 text-[12px] text-muted-foreground">
          A receipt proves what the gateway charged and that it cannot deny it later. Whether the charge was fair is what the recount shows;
          the client already refuses to sign for more than it counted, so an honest receipt and the channel's payout agree.
        </p>
      </main>
    </div>
  )
}

function safeUrl(u: string): string {
  try {
    return normalizeGatewayUrl(u)
  } catch {
    return gatewayUrl()
  }
}
