import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, ArrowUp, ExternalLink, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { Logo } from '@/sections/Nav'
import { meter, useMeter, W, K, PRICE_IN_1K, PRICE_OUT_1K, type Message, type LogKind } from '@/lib/meterSim'
import { cn, fmtAmount, short } from '@/lib/utils'

const SUGGESTIONS = [
  'How does the payment channel work?',
  'What does this cost per token?',
  'Why build this on Stellar?',
]

const ease = [0.16, 1, 0.3, 1] as const

function Stat({ label, value, tone, sub }: { label: string; value: string; tone?: 'primary' | 'signed'; sub?: string }) {
  return (
    <div>
      <p className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
        {tone && <span className={cn('size-2 rounded-full', tone === 'primary' ? 'bg-primary' : 'bg-signed')} />}
        {label}
      </p>
      <p className={cn('tabular mt-1 font-mono text-[15px]', tone === 'primary' ? 'text-primary' : tone === 'signed' ? 'text-signed' : 'text-foreground')}>
        {value}
      </p>
      {sub && <p className="font-mono text-[10px] text-muted-foreground">{sub}</p>}
    </div>
  )
}

function MeterPanel() {
  const s = useMeter()
  const unpaid = s.U - s.S
  const fill = Math.min(1, unpaid / W)
  const left = Math.max(0, s.deposit - s.U)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Meter</CardTitle>
        <Badge variant={s.paying ? 'signed' : 'danger'}>{s.paying ? 'signing' : 'not signing'}</Badge>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-baseline gap-2">
          <span className="font-display text-5xl font-semibold tabular tracking-tight">{(s.promptTokens + s.completionTokens).toLocaleString()}</span>
          <span className="text-sm text-muted-foreground">tokens</span>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Stat label="consumed U" value={`${fmtAmount(s.U, 5)} XLM`} tone="primary" />
          <Stat label="signed S" value={`${fmtAmount(s.S, 5)} XLM`} tone="signed" />
          <Stat label="deposit left" value={`${fmtAmount(left, 4)} XLM`} />
          <Stat label="prompt · completion" value={`${s.promptTokens} · ${s.completionTokens}`} />
        </div>
        <div>
          <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
            <span>unpaid U − S</span>
            <span className={cn(fill >= 1 && 'text-danger')}>{unpaid.toLocaleString()} / {W.toLocaleString()} (W)</span>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted">
            <div
              className={cn('h-full w-full origin-left rounded-full transition-[transform,background-color] duration-150', fill >= 1 ? 'bg-danger' : 'bg-primary')}
              style={{ transform: `scaleX(${fill})` }}
            />
          </div>
        </div>
        <label className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-sm">
          <span>
            Client signs commitments
            <span className="block font-mono text-[10px] text-muted-foreground">turn off mid-answer to hit the window</span>
          </span>
          <Switch checked={s.paying} onCheckedChange={meter.setPaying} label="Client signs commitments" />
        </label>
        <p className="font-mono text-[10px] leading-relaxed text-muted-foreground">
          {fmtAmount(PRICE_IN_1K, 4)} XLM / 1k prompt · {fmtAmount(PRICE_OUT_1K, 4)} XLM / 1k completion · meter every {K} tokens
        </p>
      </CardContent>
    </Card>
  )
}

function ChannelPanel() {
  const s = useMeter()
  const [deposit, setDeposit] = useState('5')
  const statusTone = s.status === 'open' ? 'signed' : s.status === 'closed' ? 'default' : 'primary'
  const xlm = Number(deposit)
  const valid = Number.isFinite(xlm) && xlm >= 0.1 && xlm <= 10000

  return (
    <Card>
      <CardHeader>
        <CardTitle>Channel</CardTitle>
        <Badge variant={statusTone}>
          {(s.status === 'opening' || s.status === 'closing') && <Loader2 className="size-3 animate-spin" />}
          {s.status === 'none' ? 'not opened' : s.status}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        <AnimatePresence mode="wait" initial={false}>
          {(s.status === 'none' || s.status === 'opening') && (
            <motion.form
              key="open"
              initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.3, ease }}
              onSubmit={(e) => { e.preventDefault(); if (valid) meter.open(xlm) }}
              className="space-y-3"
            >
              <label className="block text-sm">
                Deposit
                <div className="mt-1.5 flex items-center rounded-md border border-input bg-background focus-within:border-primary">
                  <input
                    inputMode="decimal"
                    value={deposit}
                    onChange={(e) => setDeposit(e.target.value)}
                    className="tabular w-full bg-transparent px-3 py-2 font-mono text-sm outline-none"
                    aria-label="Deposit in XLM"
                    aria-invalid={!valid}
                  />
                  <span className="px-3 font-mono text-xs text-muted-foreground">XLM</span>
                </div>
              </label>
              <Button type="submit" className="w-full" disabled={!valid || s.status === 'opening'}>
                {s.status === 'opening' ? <><Loader2 className="animate-spin" /> Deploying channel…</> : 'Open channel'}
              </Button>
              <p className="font-mono text-[10px] text-muted-foreground">Transaction 1 of 2. Unused deposit is refunded on close.</p>
            </motion.form>
          )}

          {(s.status === 'open' || s.status === 'closing') && (
            <motion.div key="live" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3, ease }} className="space-y-3">
              <Row k="contract" v={short(s.channel!, 6, 6)} />
              <Row k="deposit D" v={`${fmtAmount(s.deposit, 2)} XLM`} />
              <Row k="deploy tx" v={short(s.deployTx!, 8, 6)} link />
              <Row k="on-chain txs" v={`${s.txCount} of 2`} />
              <Button variant="outline" className="w-full" onClick={meter.close} disabled={s.busy || s.status === 'closing'}>
                {s.status === 'closing' ? <><Loader2 className="animate-spin" /> Settling…</> : 'Close and settle'}
              </Button>
            </motion.div>
          )}

          {s.status === 'closed' && (
            <motion.div key="closed" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease }} className="space-y-4">
              <div>
                <div className="flex h-3 overflow-hidden rounded-full bg-muted">
                  <motion.div className="h-full bg-signed" initial={{ width: 0 }} animate={{ width: `${((s.paid ?? 0) / s.deposit) * 100}%` }} transition={{ duration: 1, ease }} />
                  <motion.div className="h-full bg-foreground/30" initial={{ width: 0 }} animate={{ width: `${((s.refunded ?? 0) / s.deposit) * 100}%` }} transition={{ duration: 1, delay: 0.2, ease }} />
                </div>
                <div className="mt-3 grid grid-cols-2 gap-4">
                  <Stat label="paid to gateway" value={`${fmtAmount(s.paid ?? 0, 5)} XLM`} tone="signed" />
                  <Stat label="refunded to you" value={`${fmtAmount(s.refunded ?? 0, 5)} XLM`} />
                </div>
              </div>
              <Row k="close tx" v={short(s.closeTx!, 8, 6)} link />
              <Row k="on-chain txs" v="2 of 2" />
              <Button variant="outline" className="w-full" onClick={meter.reset}><RotateCcw /> New session</Button>
            </motion.div>
          )}
        </AnimatePresence>
      </CardContent>
    </Card>
  )
}

function Row({ k, v, link }: { k: string; v: string; link?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 font-mono text-xs">
      <span className="text-muted-foreground">{k}</span>
      <span className="flex items-center gap-1.5 text-foreground">
        {v}
        {link && <ExternalLink className="size-3 text-muted-foreground" aria-label="explorer link available on testnet" />}
      </span>
    </div>
  )
}

const LOG_TONE: Record<LogKind, string> = {
  meter: 'text-primary', commit: 'text-signed', tx: 'text-foreground', info: 'text-muted-foreground', warn: 'text-danger',
}

function EventLog() {
  const s = useMeter()
  return (
    <Card className="flex min-h-0 flex-col">
      <CardHeader><CardTitle>Events</CardTitle><span className="font-mono text-[10px] text-muted-foreground">{s.log.length}</span></CardHeader>
      <CardContent className="min-h-0 flex-1 overflow-y-auto">
        {s.log.length === 0 ? (
          <p className="font-mono text-xs text-muted-foreground">Meter events, commitments and transactions appear here.</p>
        ) : (
          <ul className="space-y-1.5 font-mono text-[11px]">
            <AnimatePresence initial={false}>
              {s.log.map((l) => (
                <motion.li key={l.id} layout initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25 }} className="flex gap-2">
                  <span className="shrink-0 text-muted-foreground/50">{new Date(l.at).toLocaleTimeString('en-GB')}</span>
                  <span className={LOG_TONE[l.kind]}>{l.text}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function Bubble({ m }: { m: Message }) {
  if (m.role === 'user') {
    return (
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }} className="flex justify-end">
        <p className="max-w-[80%] rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-[15px]">{m.text}</p>
      </motion.div>
    )
  }
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }} className="max-w-[88%]">
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">
        {m.text}
        {(m.status === 'streaming' || m.status === 'paused') && (
          <span className={cn('ml-0.5 inline-block h-4 w-[7px] translate-y-0.5 rounded-[2px] animate-pulse', m.status === 'paused' ? 'bg-danger' : 'bg-primary')} />
        )}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
        <span>{m.completionTokens} tokens</span>
        <span>·</span>
        <span className="text-primary">{fmtAmount(m.cost, 6)} XLM</span>
        {m.note && <Badge variant={m.status === 'paused' ? 'primary' : 'danger'}>{m.note}</Badge>}
      </div>
    </motion.div>
  )
}

function Chat() {
  const s = useMeter()
  const [input, setInput] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const canSend = s.status === 'open' && !s.busy

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [s.messages])

  const submit = (text: string) => {
    if (!canSend || !text.trim()) return
    meter.send(text.trim())
    setInput('')
  }

  return (
    <Card className="flex min-h-[60vh] flex-col lg:min-h-0">
      <CardHeader className="border-b border-border pb-4">
        <CardTitle>Chat · meter/mock</CardTitle>
        <span className="font-mono text-[11px] text-muted-foreground">OpenAI-compatible stream</span>
      </CardHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        {s.messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.6, ease }}>
              <p className="font-display text-3xl font-semibold tracking-tight">
                {s.status === 'open' ? 'Ask anything. Watch the meter.' : 'Open a channel to start.'}
              </p>
              <p className="mx-auto mt-3 max-w-sm text-sm text-muted-foreground">
                {s.status === 'open'
                  ? `Every ${K} tokens the gateway reports cost and your client signs for what it received.`
                  : 'Pick a deposit in the Channel panel. It is the first of only two transactions.'}
              </p>
            </motion.div>
            {s.status === 'open' && (
              <div className="mt-8 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((q, i) => (
                  <motion.button
                    key={q}
                    initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + i * 0.06, duration: 0.4, ease }}
                    onClick={() => submit(q)}
                    className="rounded-full border border-border px-4 py-2 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
                  >
                    {q}
                  </motion.button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {s.messages.map((m) => <Bubble key={m.id} m={m} />)}
            <div ref={end} />
          </div>
        )}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); submit(input) }} className="border-t border-border p-3">
        <div className="flex items-center gap-2 rounded-full border border-input bg-background pl-4 pr-1.5 focus-within:border-primary/60">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={s.status === 'open' ? 'Message the model…' : 'Open a channel first'}
            disabled={s.status !== 'open'}
            className="h-11 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground/60 disabled:cursor-not-allowed"
            aria-label="Message"
          />
          <Button type="submit" size="icon" disabled={!canSend || !input.trim()} aria-label="Send">
            {s.busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}
          </Button>
        </div>
      </form>
    </Card>
  )
}

export default function Console() {
  useEffect(() => { window.scrollTo(0, 0) }, [])
  return (
    <div className="flex min-h-screen flex-col lg:h-screen">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <a href="#top" className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Back to landing page">
            <ArrowLeft className="size-4" />
          </a>
          <Logo />
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">/ console</span>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="primary">testnet</Badge>
          <Badge>simulated in browser</Badge>
        </div>
      </header>
      <motion.main
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.5 }}
        className="grid min-h-0 flex-1 gap-4 p-4 sm:p-6 lg:grid-cols-[1fr_380px]"
      >
        <Chat />
        <div className="flex min-h-0 flex-col gap-4 lg:overflow-y-auto">
          <MeterPanel />
          <ChannelPanel />
          <div className="min-h-[220px] flex-1 lg:min-h-[200px]"><EventLog /></div>
        </div>
      </motion.main>
    </div>
  )
}
