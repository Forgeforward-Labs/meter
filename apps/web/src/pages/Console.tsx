import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, ArrowUp, ChevronDown, Compass, Receipt, ExternalLink, LayoutDashboard, Loader2, LogOut, RotateCcw, Server, ShieldAlert, ShieldCheck, Wallet } from 'lucide-react'
import { TOLERANCE_MIN_TOKENS, TOLERANCE_PCT, rateText } from '@meter/protocol'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { Logo } from '@/sections/Nav'
import { Markdown } from '@/components/Markdown'
import { explorerUrl, meter, providerOf, useMeter, type Message, type LogKind, useUnit } from '@/lib/meterStore'
import { downloadReceipt, openInVerifier } from '@/lib/receipt'
import { cn, fmtUnits, short } from '@/lib/utils'
import { AGENTS, LANGUAGES } from '@/lib/agents'
import { bill as makeBill, type BillLine } from '@/lib/bill'
import { tour, useTour } from '@/lib/tour'
import { TourStrip } from '@/components/TourStrip'
import { DEFAULT_GATEWAY_URL, isDefaultGateway } from '@/lib/gateway'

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
  const unit = useUnit()
  const s = useMeter()
  const unpaid = s.U > s.S ? s.U - s.S : 0n
  const fill = s.W > 0n ? Math.min(1, Number((unpaid * 1000n) / s.W) / 1000) : 0
  const left = s.deposit > s.U ? s.deposit - s.U : 0n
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
          <Stat label="consumed U" value={`${fmtUnits(s.U, 5)} ${unit}`} tone="primary" />
          <Stat label="signed S" value={`${fmtUnits(s.S, 5)} ${unit}`} tone="signed" />
          <Stat label="deposit left" value={`${fmtUnits(left, 4)} ${unit}`} />
          <Stat label="prompt · completion" value={`${s.promptTokens} · ${s.completionTokens}`} />
        </div>
        <div>
          <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
            <span>unpaid U − S</span>
            <span className={cn(fill >= 1 && 'text-danger')}>{unpaid.toLocaleString()} / {s.W.toLocaleString()} (W)</span>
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
          {fmtUnits(s.priceIn1k, 4)} {unit} / 1k prompt · {fmtUnits(s.priceOut1k, 4)} {unit} / 1k completion · meter every {s.K} tokens
        </p>
      </CardContent>
    </Card>
  )
}

/**
 * The client's own token count next to the gateway's. The SDK signs only while the gateway's
 * count stays within tolerance; past it, it refuses, closes the channel and keeps the refund.
 */
function AuditPanel() {
  const unit = useUnit()
  const s = useMeter()
  const a = s.audit
  if (s.status === 'none' || s.status === 'opening') return null
  const diff = a.gateway - a.own
  const refused = a.refused
  const tone = refused ? 'danger' : diff > 0 ? 'primary' : 'signed'
  const stellar = s.mode === 'stellar'
  return (
    <Card className={cn(refused && 'border-danger/40')}>
      <CardHeader>
        <CardTitle>Audit</CardTitle>
        <Badge variant={tone}>
          {refused ? <ShieldAlert className="size-3" /> : <ShieldCheck className="size-3" />}
          {refused ? 'over-report refused' : diff > 0 ? `+${diff} within tolerance` : 'counts match'}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        {refused && (
          <div role="alert" className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-danger">
            <p className="font-medium">Gateway over-reported by {(refused.claimed - refused.counted).toLocaleString()} tokens.</p>
            <p className="mt-1 text-[13px] leading-relaxed">
              {s.status === 'closed'
                ? <>Payment refused, channel closed, {fmtUnits(s.refunded ?? 0n, 5)} {unit} refunded.</>
                : <>Payment refused. Closing the channel with the last honest commitment…</>}
            </p>
            {s.status === 'closed' && s.closeTx && (
              stellar
                ? <a className="mt-1.5 inline-flex items-center gap-1 font-mono text-[11px] underline-offset-4 hover:underline" href={explorerUrl('tx', s.closeTx)} target="_blank" rel="noreferrer">close tx {short(s.closeTx, 8, 6)} <ExternalLink className="size-3" /></a>
                : <p className="mt-1.5 font-mono text-[11px]">close tx {short(s.closeTx, 8, 6)} (local chain)</p>
            )}
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          <Stat label="your count" value={a.own.toLocaleString()} sub="completion tokens" />
          <Stat label="gateway's count" value={a.gateway.toLocaleString()} sub={diff > 0 ? `+${diff.toLocaleString()} over yours` : diff < 0 ? `${diff.toLocaleString()} (under is fine)` : 'same as yours'} />
        </div>
        <p className="font-mono text-[10px] leading-relaxed text-muted-foreground">
          The SDK counts every token itself and signs only while the gateway's count is within {TOLERANCE_PCT}% or {TOLERANCE_MIN_TOKENS} tokens of its own.
        </p>
      </CardContent>
    </Card>
  )
}

function ChannelPanel() {
  const unit = useUnit()
  const s = useMeter()
  const [deposit, setDeposit] = useState('5')
  const statusTone = s.status === 'open' ? 'signed' : s.status === 'closed' ? 'default' : 'primary'
  const min = BigInt(s.discovery?.assets?.find((a) => a.code === s.payIn)?.minDeposit ?? s.discovery?.minDeposit ?? '0')
  const stellar = s.mode === 'stellar'
  const useWallet = stellar && s.funding === 'wallet' && !!s.wallet
  const wellFormed = /^\d+(\.\d{1,7})?$/.test(deposit.trim()) && Number(deposit) <= 10000
  const native = unit === 'XLM'
  const testnet = s.discovery?.network === 'stellar:testnet'
  const heldAsset = s.wallet?.assetBalance ?? 0n
  // XLM: keep 1.5 in the wallet for the account reserve and fees. USDC: the deposit must be
  // held already on pubnet; on testnet the shortfall is bought with XLM when opening.
  const cantAfford = useWallet && wellFormed && typeof s.wallet?.balance === 'bigint' && (native
    ? unitsOf(deposit) + 15_000_000n > s.wallet.balance
    : !testnet && unitsOf(deposit) > heldAsset)
  const buys = useWallet && !native && testnet && wellFormed && unitsOf(deposit) > heldAsset
  const payable = !s.discovery?.assets || s.discovery.assets.find((a) => a.code === s.payIn)?.available !== false
  const valid = wellFormed && unitsOf(deposit) >= min && s.gateway === 'online' && !cantAfford && payable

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
              onSubmit={(e) => { e.preventDefault(); if (valid) void meter.open(deposit.trim()) }}
              className="space-y-3"
            >
              <PayInPicker />
              {stellar && <FundingPicker />}
              <label className="block text-sm">
                Deposit
                <div className="mt-1.5 flex items-center rounded-md border border-input bg-background transition-[border-color,box-shadow] focus-within:border-primary focus-within:ring-2 focus-within:ring-ring/30">
                  <input
                    inputMode="decimal"
                    value={deposit}
                    onChange={(e) => setDeposit(e.target.value)}
                    className="tabular w-full bg-transparent px-3 py-2 font-mono text-sm outline-none"
                    aria-label={`Deposit in ${unit}`}
                    aria-invalid={!valid}
                  />
                  <span className="px-3 font-mono text-xs text-muted-foreground">{unit}</span>
                </div>
              </label>
              <Button type="submit" className="w-full" disabled={!valid || s.status === 'opening'}>
                {s.status === 'opening' ? <><Loader2 className="animate-spin" /> {s.opening ?? 'Deploying channel…'}</> : 'Open channel'}
              </Button>
              {cantAfford && (
                <p className="font-mono text-[10px] text-danger">
                  {native
                    ? <>Not enough XLM: the wallet holds {fmtUnits(s.wallet!.balance as bigint, 2)} and keeps 1.5 for reserve and fees.</>
                    : <>Not enough {unit}: the wallet holds {fmtUnits(heldAsset, 2)}.</>}
                </p>
              )}
              <p className="font-mono text-[10px] text-muted-foreground">
                Transaction 1 of 2. Unused deposit is refunded on close.{' '}
                {!stellar
                  ? `Minimum ${fmtUnits(min, 1)} ${unit}.`
                  : useWallet
                    ? 'Your wallet signs this deploy once; tokens are paid with a key held in this tab, so streaming needs no popups. The refund goes back to your wallet.'
                    : native
                      ? 'A throwaway testnet wallet is created and funded by Friendbot.'
                      : `A throwaway testnet wallet is funded by Friendbot and buys the ${unit} deposit with XLM on the testnet exchange.`}
                {buys && ` First your wallet signs one more transaction: it ${s.wallet?.assetBalance == null ? `adds a ${unit} trustline and ` : ''}buys ${fmtUnits(unitsOf(deposit) - heldAsset, 2)} ${unit} with XLM on the testnet exchange.`}
              </p>
            </motion.form>
          )}

          {(s.status === 'open' || s.status === 'closing') && (
            <motion.div key="live" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3, ease }} className="space-y-3">
              <Row k="contract" v={short(s.channel!, 6, 6)} href={stellar ? explorerUrl('contract', s.channel!) : undefined} />
              <Row k="deposit D" v={`${fmtUnits(s.deposit, 2)} ${unit}`} />
              <Row k="deploy tx" v={short(s.deployTx!, 8, 6)} href={stellar ? explorerUrl('tx', s.deployTx!) : undefined} />
              <Row k="on-chain txs" v={`${s.txCount} of 2`} />
              <Button variant="outline" className="w-full" onClick={() => void meter.close()} disabled={s.busy || s.status === 'closing'}>
                {s.status === 'closing' ? <><Loader2 className="animate-spin" /> Settling…</> : 'Close and settle'}
              </Button>
            </motion.div>
          )}

          {s.status === 'closed' && (
            <motion.div key="closed" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease }} className="space-y-4">
              <div>
                <div className="flex h-3 overflow-hidden rounded-full bg-muted">
                  <motion.div className="h-full bg-signed" initial={{ width: 0 }} animate={{ width: `${pct(s.paid ?? 0n, s.deposit)}%` }} transition={{ duration: 1, ease }} />
                  <motion.div className="h-full bg-foreground/30" initial={{ width: 0 }} animate={{ width: `${pct(s.refunded ?? 0n, s.deposit)}%` }} transition={{ duration: 1, delay: 0.2, ease }} />
                </div>
                <div className="mt-3 grid grid-cols-2 gap-4">
                  <Stat label="paid to gateway" value={`${fmtUnits(s.paid ?? 0n, 5)} ${unit}`} tone="signed" />
                  <Stat label="refunded to you" value={`${fmtUnits(s.refunded ?? 0n, 5)} ${unit}`} />
                </div>
              </div>
              <Row k="close tx" v={s.closeTx ? short(s.closeTx, 8, 6) : 'none (nothing signed)'} href={stellar && s.closeTx ? explorerUrl('tx', s.closeTx) : undefined} />
              <Row k="on-chain txs" v={`${s.txCount} of 2`} />
              <Button variant="outline" className="w-full" onClick={meter.reset}><RotateCcw /> New session</Button>
            </motion.div>
          )}
        </AnimatePresence>
      </CardContent>
    </Card>
  )
}

/** XLM or USDC: shown when the gateway accepts more than one asset. */
function PayInPicker() {
  const s = useMeter()
  const d = s.discovery
  if (!d?.assets || d.assets.length < 2) return null
  const pricing = d.assets[0]!
  const chosen = d.assets.find((a) => a.code === s.payIn) ?? pricing
  const opening = s.status === 'opening'
  return (
    <div className="space-y-1.5">
      <div role="radiogroup" aria-label="Pay in" className="grid grid-flow-col auto-cols-fr gap-1 rounded-full border border-border bg-muted/40 p-1 font-mono text-[11px]">
        {d.assets.map((a) => (
          <button
            key={a.code}
            type="button"
            role="radio"
            aria-checked={s.payIn === a.code}
            disabled={opening}
            title={a.available ? undefined : a.reason}
            onClick={() => meter.setPayIn(a.code)}
            className={cn('rounded-full px-3 py-1.5 transition-colors', s.payIn === a.code ? 'bg-primary/15 text-primary ring-1 ring-primary/30' : 'text-muted-foreground hover:text-foreground', !a.available && 'line-through opacity-60')}
          >
            Pay in {a.code}
          </button>
        ))}
      </div>
      <p className="font-mono text-[10px] text-muted-foreground">
        {chosen.code === pricing.code
          ? `Prices are set in ${pricing.code}.`
          : chosen.available && chosen.rate
            ? <>1 {pricing.code} = {rateText(chosen.rate)} {chosen.code}, a live quote from the Stellar exchange ({ageText(chosen.rate.at)}). The prices are locked for the channel when it opens.</>
            : <span className="text-danger">{chosen.code} is not accepted right now: {chosen.reason ?? 'no exchange rate'}.</span>}
      </p>
    </div>
  )
}

function ageText(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`
}

function FundingPicker() {
  const unit = useUnit()
  const s = useMeter()
  const w = s.wallet
  const opening = s.status === 'opening'
  if (!w) {
    return (
      <div className="space-y-2">
        <Button type="button" variant="outline" className="w-full" onClick={() => void meter.connectWallet()} disabled={s.walletBusy || opening}>
          {s.walletBusy ? <Loader2 className="animate-spin" /> : <Wallet />} Connect wallet
        </Button>
        <p className="font-mono text-[10px] text-muted-foreground">Freighter (Varial), xBull, Albedo, LOBSTR, Hana or Rabet. Or skip it and use a throwaway demo wallet.</p>
      </div>
    )
  }
  const xlm = w.balance === undefined ? '…' : w.balance === null ? 'not on testnet yet' : `${fmtUnits(w.balance, 2)} XLM`
  // a USDC gateway: show what the wallet holds of it too (none yet = it is bought on open)
  const balance = unit === 'XLM' || w.balance == null ? xlm
    : `${w.assetBalance == null ? 'no' : fmtUnits(w.assetBalance, 2)} ${unit} · ${xlm}`
  return (
    <div className="space-y-2">
      <div role="radiogroup" aria-label="Fund the channel from" className="grid grid-cols-2 gap-1 rounded-full border border-border bg-muted/40 p-1 font-mono text-[11px]">
        {(['wallet', 'demo'] as const).map((f) => (
          <button
            key={f}
            type="button"
            role="radio"
            aria-checked={s.funding === f}
            disabled={opening}
            onClick={() => meter.setFunding(f)}
            className={cn('rounded-full px-3 py-1.5 transition-colors', s.funding === f ? 'bg-primary/15 text-primary ring-1 ring-primary/30' : 'text-muted-foreground hover:text-foreground')}
          >
            {f === 'wallet' ? 'Your wallet' : 'Demo wallet'}
          </button>
        ))}
      </div>
      {s.funding === 'wallet' && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/40 px-3 py-2">
          <div className="min-w-0">
            <a href={explorerUrl('account', w.address)} target="_blank" rel="noreferrer" className="block truncate font-mono text-xs text-foreground hover:text-primary">
              {short(w.address, 6, 6)}
            </a>
            <p className="font-mono text-[10px] text-muted-foreground">{w.walletId} · {balance}</p>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={() => void meter.disconnectWallet()} disabled={opening} aria-label="Disconnect wallet" title="Disconnect wallet">
            <LogOut />
          </Button>
        </div>
      )}
    </div>
  )
}

function unitsOf(xlm: string): bigint {
  const [w = '0', f = ''] = xlm.trim().split('.')
  return BigInt(w || '0') * 10_000_000n + BigInt((f + '0000000').slice(0, 7))
}

function pct(part: bigint, whole: bigint): number {
  return whole > 0n ? Number((part * 10_000n) / whole) / 100 : 0
}

function Row({ k, v, href }: { k: string; v: string; href?: string | undefined }) {
  return (
    <div className="flex items-center justify-between gap-3 font-mono text-xs">
      <span className="text-muted-foreground">{k}</span>
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-foreground underline-offset-4 hover:text-primary hover:underline">
          {v}
          <ExternalLink className="size-3 text-muted-foreground" aria-label="open in Stellar Expert" />
        </a>
      ) : (
        <span className="text-foreground">{v}</span>
      )}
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
                  {l.href ? (
                    <a href={l.href} target="_blank" rel="noreferrer" className={cn(LOG_TONE[l.kind], 'underline-offset-4 hover:underline')}>{l.text} ↗</a>
                  ) : (
                    <span className={LOG_TONE[l.kind]}>{l.text}</span>
                  )}
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

const n = (x: number | bigint) => x.toLocaleString('en-US')

function BillRow({ label, l }: { label: string; l: BillLine }) {
  const unit = useUnit()
  const rounded = l.exact !== l.cost.toString()
  return (
    <div className="grid grid-cols-[5.5rem_1fr_auto] items-baseline gap-x-3 py-1">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0">
        {n(l.tokens)} tokens × {n(l.price1k)} ÷ 1,000 = {rounded ? <>{l.exact} → <span className="text-foreground">{n(l.cost)}</span></> : <span className="text-foreground">{n(l.cost)}</span>}
        {l.own !== l.tokens && <span className="ml-2 text-primary">(you counted {n(l.own)})</span>}
      </span>
      <span className="tabular text-right text-foreground">{fmtUnits(l.cost, 7)} {unit}</span>
    </div>
  )
}

/** The answer's bill, line by line, worked out from the gateway's prices and counts, next to the client's own count. */
function AnswerBill({ m }: { m: Message }) {
  const unit = useUnit()
  const [own, setOpen] = useState(false)
  const t = useTour()
  const open = own || t.billFor === m.id
  const ref = useRef<HTMLDivElement>(null)
  // the tour opened this bill: bring it into view in the chat
  useEffect(() => {
    if (t.billFor === m.id) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [t.billFor, m.id])
  if (!m.billing || (m.billing.gwPrompt === 0 && m.promptTokens === 0)) return null
  const b = makeBill({ ...m.billing, ownPrompt: m.promptTokens, ownCompletion: m.completionTokens })
  const live = m.status === 'streaming' || m.status === 'paused'
  const extra = b.prompt.tokens - b.prompt.own + b.completion.tokens - b.completion.own
  return (
    <div ref={ref} className="mt-1.5 scroll-mb-4 font-mono text-[11px]">
      <button
        type="button"
        onClick={() => {
          if (t.billFor === m.id) tour.hideBill()
          setOpen(!open)
          if (!open) tour.sawBill()
        }}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <Receipt className="size-3.5" />
        {open ? 'Hide the bill' : 'Bill'}
        <span className={cn(b.verdict === 'over' ? 'text-danger' : b.verdict === 'within' ? 'text-primary' : 'text-signed')}>
          {b.verdict === 'match' ? '· your count matches' : b.verdict === 'within' ? `· +${extra} within tolerance` : '· over-reported'}
        </span>
        <ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-2 max-w-xl rounded-md border border-border bg-muted/30 px-3 py-2.5">
          <p className="pb-1 text-[10px] text-muted-foreground">base units (1 {unit} = 10,000,000) · price per 1,000 tokens · each line rounds up to a whole unit</p>
          <BillRow label="prompt" l={b.prompt} />
          <BillRow label="completion" l={b.completion} />
          <div className="mt-1 grid grid-cols-[5.5rem_1fr_auto] items-baseline gap-x-3 border-t border-border/60 pt-1.5">
            <span className="text-muted-foreground">total</span>
            <span>{n(b.total)} base units{b.roundedUp !== '0' && <span className="text-muted-foreground"> (rounding added {b.roundedUp})</span>}</span>
            <span className="tabular text-right font-medium text-primary">{fmtUnits(b.total, 7)} {unit}</span>
          </div>
          <ul className="mt-2 space-y-0.5 text-muted-foreground">
            <li>
              Gateway's running total rose by {n(b.charged)}
              {b.charged === b.total ? ', the same as this bill.' : live ? ' so far.' : `, ${n(b.charged - b.total)} different from this bill.`}
            </li>
            <li>
              {b.verdict === 'match'
                ? `Your client counted the same ${n(b.prompt.own)} prompt and ${n(b.completion.own)} completion tokens itself.`
                : b.verdict === 'within'
                  ? `Your client counted ${n(b.prompt.own)} + ${n(b.completion.own)} tokens (${fmtUnits(b.ownTotal, 7)} ${unit}) and signed the gateway's figure: within 2% or 8 tokens.`
                  : `Your client counted ${n(b.prompt.own)} + ${n(b.completion.own)} tokens and refused to sign more.`}
            </li>
          </ul>
          {m.receipt && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-2">
              <span className={cn('inline-flex items-center gap-1.5', m.receipt.ok ? 'text-signed' : 'text-danger')}>
                {m.receipt.ok ? <ShieldCheck className="size-3.5" /> : <ShieldAlert className="size-3.5" />}
                {m.receipt.ok ? 'Signed receipt · checks out' : 'Signed receipt · does not check out'}
              </span>
              <button type="button" className="text-primary hover:underline" onClick={() => openInVerifier(m.receipt!.bundle)}>Verify receipt</button>
              <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => downloadReceipt(m.receipt!.bundle)}>Download</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Bubble({ m }: { m: Message }) {
  const unit = useUnit()
  if (m.role === 'user') {
    return (
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }} className="flex justify-end">
        <p className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-[15px]">{m.text}</p>
      </motion.div>
    )
  }
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }} className="min-w-0 max-w-[88%]">
      <div className="text-[15px] leading-relaxed text-foreground/90">
        {/* small models sometimes echo the "A:" of the ready answers in the system prompt */}
        <Markdown text={m.text.replace(/^\s*A:\s*/, '')} />
        {(m.status === 'streaming' || m.status === 'paused') && (
          <span className={cn('mt-1 inline-block h-4 w-[7px] rounded-[2px] animate-pulse', m.status === 'paused' ? 'bg-danger' : 'bg-primary')} />
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
        {m.model && <><span title={m.model}>{AGENTS.find((a) => a.id === m.agent)?.name ?? 'Assistant'} · {modelLabel(m.model)}</span><span>·</span></>}
        <span>{m.completionTokens} tokens</span>
        <span>·</span>
        <span className="text-primary">{fmtUnits(m.cost, 7)} {unit}</span>
        {m.note && <Badge variant={m.status === 'paused' ? 'primary' : 'danger'}>{m.note}</Badge>}
      </div>
      <AnswerBill m={m} />
    </motion.div>
  )
}

/** `ollama/qwen2.5:0.5b` → `qwen2.5:0.5b`; ids without a provider prefix stay as they are. */
function modelLabel(id: string): string {
  return id.replace(/^(ollama|openrouter|claude|demo)\//, '')
}

const PROVIDER_LABELS: Record<string, string> = { ollama: 'Ollama', openrouter: 'OpenRouter', claude: 'Claude', mock: 'Demo', openai: 'Upstream', default: 'Upstream' }

function backendLabel(b: string | undefined): string {
  if (!b) return 'OpenAI-compatible stream'
  if (b === 'mock') return 'demo model (canned answers)'
  if (b === 'ollama') return 'Ollama · self-hosted'
  if (b === 'openrouter') return 'OpenRouter'
  if (b === 'claude') return 'Claude · Anthropic API'
  return b.replace(/^openai:/, '')
}

/** Providers to offer: the ones the gateway has switched on, plus any it serves that its list misses. Off ones are left out, so visitors never see setup hints. */
function providerOptions(s: ReturnType<typeof useMeter>): { id: string; label: string; enabled: boolean; hint?: string }[] {
  const served = [...new Set(s.models.map(providerOf))]
  const listed = s.discovery?.providers ?? []
  const extra = served.filter((id) => !listed.some((p) => p.id === id)).map((id) => ({ id, label: PROVIDER_LABELS[id] ?? id, enabled: true }))
  return [...listed.map((p) => ({ ...p, enabled: p.enabled && served.includes(p.id) })).filter((p) => p.enabled), ...extra]
}

function Picker({ label, value, onChange, disabled, children }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{label}</span>
      <span className="relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className="w-full appearance-none truncate rounded-md border border-input bg-background py-1.5 pl-2.5 pr-7 text-sm outline-none transition-[border-color,box-shadow] focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
        >
          {children}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      </span>
    </label>
  )
}

function ChatSettings() {
  const unit = useUnit()
  const s = useMeter()
  if (s.gateway !== 'online') return null
  const agent = AGENTS.find((a) => a.id === s.agent) ?? AGENTS[0]!
  const current = s.models.find((m) => m.id === s.model)
  const provider = current ? providerOf(current) : ''
  const providers = providerOptions(s)
  const providerModels = s.models.filter((m) => providerOf(m) === provider)
  return (
    <div className="border-b border-border px-5 py-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Picker label="Agent" value={agent.id} onChange={meter.setAgent} disabled={s.busy}>
          {AGENTS.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Picker>
        <Picker label="Provider" value={provider} onChange={meter.setProvider} disabled={s.busy}>
          {providers.map((p) => (
            <option key={p.id} value={p.id} disabled={!p.enabled}>{p.label}{p.enabled ? '' : ` · off (${p.hint ?? 'not configured'})`}</option>
          ))}
        </Picker>
        <Picker label="Model" value={s.model} onChange={meter.setModel} disabled={s.busy}>
          {providerModels.map((m) => <option key={m.id} value={m.id}>{modelLabel(m.id)}</option>)}
        </Picker>
        <Picker label="Reply in" value={s.language} onChange={meter.setLanguage} disabled={s.busy}>
          {LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
        </Picker>
      </div>
      <p className="mt-2 font-mono text-[10px] text-muted-foreground">{agent.blurb} · {fmtUnits(s.priceOut1k, 4)} {unit} / 1k completion</p>
    </div>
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
    void meter.send(text.trim())
    setInput('')
  }

  return (
    <Card className="flex min-h-[60vh] flex-col lg:min-h-0">
      <CardHeader className="border-b border-border pb-4">
        <CardTitle>Chat</CardTitle>
        <span className="font-mono text-[11px] text-muted-foreground">{backendLabel(s.models.find((m) => m.id === s.model)?.backend ?? s.backend)}</span>
      </CardHeader>
      <ChatSettings />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        {s.messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.6, ease }}>
              <p className="font-display text-3xl font-semibold tracking-tight">
                {s.gateway === 'offline' ? 'Gateway offline.' : s.status === 'open' ? 'Ask anything. Watch the meter.' : 'Open a channel to start.'}
              </p>
              <p className="mx-auto mt-3 max-w-sm text-sm text-muted-foreground">
                {s.gateway === 'offline'
                  ? isDefaultGateway(s.gatewayUrl)
                    ? <>Start it with <code className="font-mono text-foreground">pnpm gateway</code>, then <button className="underline underline-offset-4 hover:text-foreground" onClick={() => void meter.connect()}>retry</button>. Looking for {s.gatewayUrl}.</>
                    : <>No answer from {s.gatewayUrl}. Check it is running and its <code className="font-mono text-foreground">CORS_ORIGIN</code> allows this page, then <button className="underline underline-offset-4 hover:text-foreground" onClick={() => void meter.connect()}>retry</button>, or switch gateway at the top.</>
                  : s.status === 'open'
                    ? `Every ${s.K} tokens the gateway reports cost and your client signs for what it received.`
                    : 'Pick a deposit in the Channel panel. It is the first of only two transactions.'}
              </p>
            </motion.div>
            {s.status === 'open' && (
              <div className="mt-8 flex flex-wrap justify-center gap-2">
                {(AGENTS.find((a) => a.id === s.agent) ?? AGENTS[0]!).suggestions.map((q, i) => (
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
        <div className="flex items-center gap-2 rounded-full border border-input bg-background pl-4 pr-1.5 transition-[border-color,box-shadow] focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-ring/30">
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

const hostOf = (url: string) => url.replace(/^https?:\/\//, '')

/** The gateway this console uses: shows its status, and lets a developer point it at their own. */
function GatewayPicker() {
  const s = useMeter()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(s.gatewayUrl)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const locked = s.status !== 'none' && s.status !== 'closed'
  const custom = !isDefaultGateway(s.gatewayUrl)
  const tone = s.gateway === 'online' ? 'bg-signed' : s.gateway === 'offline' ? 'bg-danger' : 'bg-muted-foreground'

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const onClick = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onClick)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onClick) }
  }, [open])

  const go = async (url: string | null) => {
    setError(null)
    setSaving(true)
    try {
      await meter.setGateway(url)
      setDraft(meter.get().gatewayUrl)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => { if (!open) { setDraft(s.gatewayUrl); setError(null) } setOpen(!open) }}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`Gateway ${s.gatewayUrl} · ${s.gateway}`}
        className="inline-flex max-w-[52vw] items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-0.5 font-mono text-[11px] tracking-wide text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground sm:max-w-[300px]"
      >
        <span className={cn('size-1.5 shrink-0 rounded-full', tone, s.gateway === 'connecting' && 'animate-pulse')} />
        <span className="truncate">{custom ? hostOf(s.gatewayUrl) : `gateway ${s.gateway}`}</span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Gateway"
            initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18, ease }}
            className="absolute right-0 top-full z-50 mt-2 w-[min(92vw,360px)] space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xl"
          >
            <form onSubmit={(e) => { e.preventDefault(); void go(draft) }} className="space-y-2">
              <label className="block text-sm">
                <span className="flex items-center gap-2"><Server className="size-3.5 text-muted-foreground" /> Gateway URL</span>
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={locked || saving}
                  spellCheck={false}
                  autoFocus
                  placeholder="https://meter.example.com"
                  aria-invalid={!!error}
                  className="mt-1.5 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-[13px] outline-none transition-[border-color,box-shadow] focus:border-primary focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </label>
              {error && <p className="font-mono text-[10px] text-danger">{error}</p>}
              <div className="flex gap-2">
                <Button type="submit" size="sm" className="flex-1" disabled={locked || saving || !draft.trim()}>
                  {saving ? <><Loader2 className="animate-spin" /> Connecting…</> : draft.trim() && draft.trim() !== s.gatewayUrl ? 'Switch' : 'Reconnect'}
                </Button>
                {custom && (
                  <Button type="button" size="sm" variant="outline" disabled={locked || saving} onClick={() => void go(null)}>Use default</Button>
                )}
              </div>
            </form>
            <div className="space-y-1 border-t border-border pt-3 font-mono text-[10px] text-muted-foreground">
              <p>
                <span className={cn('mr-1.5 inline-block size-1.5 rounded-full', tone)} />
                {s.gateway}
                {s.discovery && <> · {s.discovery.network} · {s.discovery.channelMode} channels · {s.models.length} model{s.models.length === 1 ? '' : 's'}</>}
              </p>
              {s.discovery && (
                <p className="break-all">payee {s.discovery.payee}{custom && ' · the only account this console will pay on this gateway'}</p>
              )}
              {locked
                ? <p className="text-primary">Close the channel before switching: it is tied to this gateway.</p>
                : <p>Any Meter gateway, with or without <code>/v1</code>. It must allow this page in <code>CORS_ORIGIN</code>. Remembered in this browser; default {hostOf(DEFAULT_GATEWAY_URL)}.</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export default function Console() {
  const s = useMeter()
  useEffect(() => {
    window.scrollTo(0, 0)
    void meter.connect()
    if (window.location.hash === '#tour') {
      tour.start()
      history.replaceState(null, '', '#console')
    }
  }, [])
  const t = useTour()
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
          {!t.active && (
            <button onClick={tour.start} className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" title="A one-minute walkthrough of every guarantee">
              <Compass className="size-3.5" /><span className="hidden sm:inline">guided tour</span>
            </button>
          )}
          <a href="#dashboard" className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" title="Developer dashboard">
            <LayoutDashboard className="size-3.5" /><span className="hidden sm:inline">dashboard</span>
          </a>
          <GatewayPicker />
          {s.mode && <Badge variant="primary">{s.mode === 'stellar' ? 'stellar testnet' : 'local chain'}</Badge>}
        </div>
      </header>
      <TourStrip />
      <motion.main
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.5 }}
        className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_380px]"
      >
        <Chat />
        <div className="flex min-h-0 flex-col gap-4 lg:overflow-y-auto">
          <MeterPanel />
          <AuditPanel />
          <ChannelPanel />
          <div className="min-h-[220px] flex-1 lg:min-h-[200px]"><EventLog /></div>
        </div>
      </motion.main>
    </div>
  )
}
