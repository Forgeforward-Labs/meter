import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowLeft, ExternalLink, KeyRound, Loader2, LogOut, RefreshCw, RotateCcw, Timer } from 'lucide-react'
import { fromBaseUnits, toBaseUnits, type OperatorModel, type OperatorOverview, type OperatorSession } from '@meter/protocol'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { Logo } from '@/sections/Nav'
import { DailyBars } from '@/components/DailyBars'
import { operator, useOperator } from '@/lib/operator'
import { cn, fmtUnits, short } from '@/lib/utils'
import { AssetTabs } from '@/components/AssetTabs'

const ease = [0.16, 1, 0.3, 1] as const
const big = (s: string | null | undefined) => BigInt(s ?? '0')
const modelName = (id: string) => id.replace(/^(ollama|openrouter|claude|demo)\//, '')
const XLM_RE = /^\d+(\.\d{1,7})?$/

function explorer(network: string, kind: 'tx' | 'contract' | 'account', id: string) {
  return `https://stellar.expert/explorer/${network === 'stellar:pubnet' ? 'public' : 'testnet'}/${kind}/${id}`
}

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`
  return `${Math.floor(s / 86_400)}d ${Math.round((s % 86_400) / 3600)}h`
}

function Tile({ label, value, unit, sub, tone, children }: { label: string; value: string; unit?: string; sub?: React.ReactNode; tone?: 'primary' | 'signed' | 'danger'; children?: React.ReactNode }) {
  return (
    <Card className="flex flex-col">
      <CardContent className="flex flex-1 flex-col gap-1 pt-5">
        <p className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
          {tone && <span className={cn('size-2 rounded-full', tone === 'primary' ? 'bg-primary' : tone === 'signed' ? 'bg-signed' : 'bg-danger')} />}
          {label}
        </p>
        <p className="tabular font-display text-2xl font-semibold tracking-tight">
          {value}
          {unit && <span className="ml-1.5 text-sm font-normal text-muted-foreground">{unit}</span>}
        </p>
        {sub && <p className="font-mono text-[10px] leading-relaxed text-muted-foreground">{sub}</p>}
        {children && <div className="mt-auto pt-3">{children}</div>}
      </CardContent>
    </Card>
  )
}

const IDLE_CHOICES: [number, string][] = [[5 * 60_000, 'idle 5 min'], [15 * 60_000, 'idle 15 min'], [60 * 60_000, 'idle 1 h'], [0, 'all not streaming']]

function CloseIdle() {
  const s = useOperator()
  const [idleMs, setIdleMs] = useState(IDLE_CHOICES[0]![0])
  return (
    <div className="flex items-center gap-2">
      <select
        value={idleMs}
        onChange={(e) => setIdleMs(Number(e.target.value))}
        aria-label="Which open channels to close"
        className="h-8 rounded-md border border-input bg-background px-2 font-mono text-[11px] outline-none focus:border-primary"
      >
        {IDLE_CHOICES.map(([ms, l]) => <option key={ms} value={ms}>{l}</option>)}
      </select>
      <Button size="sm" variant="outline" className="h-8 px-3 text-xs" disabled={!!s.busy || !s.overview?.totals.openSessions} onClick={() => void operator.closeIdle(idleMs)}>
        {s.busy === 'idle' ? <Loader2 className="animate-spin" /> : <Timer />} Close
      </Button>
    </div>
  )
}

function ModelRow({ m }: { m: OperatorModel }) {
  const s = useOperator()
  // prices are set in the pricing asset; other assets follow them at the live rate
  const unit = s.overview?.asset?.code ?? 'XLM'
  const [pin, setIn] = useState(fromBaseUnits(big(m.priceIn1k)))
  const [pout, setOut] = useState(fromBaseUnits(big(m.priceOut1k)))
  // Follow the gateway when the prices change elsewhere (another tab, a reset).
  const [seen, setSeen] = useState(`${m.priceIn1k}/${m.priceOut1k}`)
  if (seen !== `${m.priceIn1k}/${m.priceOut1k}`) {
    setSeen(`${m.priceIn1k}/${m.priceOut1k}`)
    setIn(fromBaseUnits(big(m.priceIn1k)))
    setOut(fromBaseUnits(big(m.priceOut1k)))
  }
  const valid = XLM_RE.test(pin.trim()) && XLM_RE.test(pout.trim())
  const changed = valid && (toBaseUnits(pin) !== big(m.priceIn1k) || toBaseUnits(pout) !== big(m.priceOut1k))
  const busy = s.busy === `model:${m.id}`
  const input = (v: string, set: (v: string) => void, label: string) => (
    <input
      value={v}
      onChange={(e) => set(e.target.value)}
      inputMode="decimal"
      aria-label={label}
      aria-invalid={!XLM_RE.test(v.trim())}
      className="tabular h-8 w-24 rounded-md border border-input bg-background px-2 text-right font-mono text-xs outline-none transition-[border-color,box-shadow] focus:border-primary focus:ring-2 focus:ring-ring/30 aria-[invalid=true]:border-danger"
    />
  )
  return (
    <tr className={cn('border-t border-border/60', !m.enabled && 'opacity-60')}>
      <td className="py-2.5 pr-3">
        <span className="block truncate">{modelName(m.id)}</span>
        <span className="font-mono text-[10px] text-muted-foreground">{m.backend}</span>
      </td>
      <td className="py-2.5 pr-3">
        <Switch checked={m.enabled} onCheckedChange={(v) => void operator.updateModel({ model: m.id, enabled: v })} label={`${m.enabled ? 'Pause' : 'Resume'} ${m.id}`} />
      </td>
      <td className="py-2.5 pr-2 text-right">{input(pin, setIn, `${m.id} prompt price, ${unit} per 1k tokens`)}</td>
      <td className="py-2.5 pr-3 text-right">{input(pout, setOut, `${m.id} completion price, ${unit} per 1k tokens`)}</td>
      <td className="whitespace-nowrap py-2.5 text-right">
        <div className="flex items-center justify-end gap-1.5">
          {m.overridden && (
            <span className="hidden font-mono text-[10px] text-muted-foreground xl:inline" title="configured prices">
              config {fromBaseUnits(big(m.configPriceIn1k))} / {fromBaseUnits(big(m.configPriceOut1k))}
            </span>
          )}
          <Button size="sm" className="h-8 px-3 text-xs" disabled={!changed || !!s.busy} onClick={() => void operator.updateModel({ model: m.id, priceIn1k: toBaseUnits(pin).toString(), priceOut1k: toBaseUnits(pout).toString() })}>
            {busy ? <Loader2 className="animate-spin" /> : 'Save'}
          </Button>
          {m.overridden && (
            <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" disabled={!!s.busy} onClick={() => void operator.updateModel({ model: m.id, reset: true })} title="Back to the configured prices, and serve it">
              <RotateCcw /> Reset
            </Button>
          )}
        </div>
      </td>
    </tr>
  )
}

function ModelsCard({ o }: { o: OperatorOverview }) {
  const unit = o.asset?.code ?? 'XLM'
  const others = (o.assets ?? []).filter((a) => a.code !== unit).map((a) => a.code)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Models and prices</CardTitle>
        <span className="font-mono text-[11px] text-muted-foreground">{unit} per 1k tokens{others.length ? ` · ${others.join(', ')} at the live rate` : ''}</span>
      </CardHeader>
      <CardContent>
        <div className="-mx-5 overflow-x-auto px-5">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="font-mono text-[10px] text-muted-foreground">
                <th className="pb-2 text-left font-normal">model</th>
                <th className="pb-2 text-left font-normal">serving</th>
                <th className="pb-2 pr-2 text-right font-normal">prompt</th>
                <th className="pb-2 pr-3 text-right font-normal">completion</th>
                <th className="pb-2"><span className="sr-only">actions</span></th>
              </tr>
            </thead>
            <tbody>{o.models.map((m) => <ModelRow key={m.id} m={m} />)}</tbody>
          </table>
        </div>
        <p className="mt-3 font-mono text-[10px] leading-relaxed text-muted-foreground">
          A session keeps the prices it opened with, so new prices reach new sessions. A paused model leaves discovery and refuses new requests, in open sessions too. Changes are stored in the gateway database and survive restarts. The credit window stays {fmtUnits(big(o.window), 5)} XLM.
        </p>
      </CardContent>
    </Card>
  )
}

function RevenueByModel({ o }: { o: OperatorOverview }) {
  const unit = o.shown ?? o.asset?.code ?? 'XLM'
  const total = o.byModel.reduce((s, m) => s + big(m.revenue), 0n)
  if (!o.byModel.length) return <p className="py-6 text-center text-sm text-muted-foreground">No requests yet.</p>
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="font-mono text-[10px] text-muted-foreground">
          <th className="pb-2 text-left font-normal">model</th>
          <th className="pb-2 text-right font-normal">requests</th>
          <th className="pb-2 text-right font-normal">tokens</th>
          <th className="pb-2 text-right font-normal">{unit}</th>
        </tr>
      </thead>
      <tbody>
        {o.byModel.map((m) => {
          const share = total > 0n ? Number((big(m.revenue) * 1000n) / total) / 10 : 0
          return (
            <tr key={m.model} className="border-t border-border/60">
              <td className="py-2 pr-2">
                <span className="flex items-baseline gap-2"><span className="truncate">{modelName(m.model)}</span><span className="font-mono text-[10px] text-muted-foreground">{m.backend}</span></span>
                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-primary/70" style={{ width: `${share}%` }} />
                </span>
              </td>
              <td className="tabular py-2 text-right font-mono text-xs">{m.requests}</td>
              <td className="tabular py-2 text-right font-mono text-xs">{(m.promptTokens + m.completionTokens).toLocaleString()}</td>
              <td className="tabular py-2 pl-2 text-right font-mono text-xs">{fmtUnits(big(m.revenue), 5)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function CloseButton({ s }: { s: OperatorSession }) {
  const st = useOperator()
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])
  if (s.status !== 'open') return null
  return (
    <Button
      size="sm"
      variant={armed ? 'default' : 'outline'}
      className="h-8 px-3 text-xs"
      disabled={!!st.busy}
      onClick={() => (armed ? (setArmed(false), void operator.close(s.sessionId)) : setArmed(true))}
      title={s.streaming ? 'A response is streaming; closing ends it' : 'Settle now with the highest commitment; the rest is refunded to the funder'}
    >
      {st.busy === `close:${s.sessionId}` ? <><Loader2 className="animate-spin" /> Settling…</> : armed ? 'Confirm' : 'Close'}
    </Button>
  )
}

function SessionsCard({ o }: { o: OperatorOverview }) {
  const stellar = o.channelMode === 'stellar'
  // "now" is the last refresh, so ages move with each poll and renders stay pure
  const now = useOperator().updatedAt ?? o.startedAt
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions{!stellar && <span className="ml-2 normal-case tracking-normal">· simulated chain</span>}</CardTitle>
        <span className="font-mono text-[11px] text-muted-foreground">latest {o.sessions.length} · idle ones close after {duration(o.idleCloseMs)}</span>
      </CardHeader>
      <CardContent>
        {!o.sessions.length ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No sessions yet.</p>
        ) : (
          <div className="-mx-5 overflow-x-auto px-5">
            <table className="w-full min-w-[640px] text-sm [&_td]:px-2 [&_td:first-child]:pl-0 [&_td:last-child]:pr-0 [&_th]:px-2 [&_th:first-child]:pl-0 [&_th:last-child]:pr-0">
              <thead>
                <tr className="font-mono text-[10px] text-muted-foreground">
                  <th className="pb-2 text-left font-normal">opened</th>
                  <th className="pb-2 text-left font-normal">funder</th>
                  <th className="pb-2 text-left font-normal">status</th>
                  <th className="hidden pb-2 text-right font-normal lg:table-cell">tokens</th>
                  <th className="pb-2 text-right font-normal">consumed / deposit</th>
                  <th className="pb-2 text-right font-normal">signed</th>
                  <th className="pb-2 text-right font-normal">unsigned</th>
                  <th className="pb-2"><span className="sr-only">actions</span></th>
                </tr>
              </thead>
              <tbody>
                {o.sessions.map((s) => {
                  const unsigned = big(s.consumed) - big(s.signed)
                  return (
                    <tr key={s.sessionId} className="border-t border-border/60 align-middle">
                      <td className="whitespace-nowrap py-2.5">
                        <span className="block">{duration(now - s.createdAt)} ago</span>
                        <span className="font-mono text-[10px] text-muted-foreground">{s.status === 'closed' ? 'closed' : `idle ${duration(now - s.lastActivityAt)}`}</span>
                      </td>
                      <td className="whitespace-nowrap py-2.5 font-mono text-[11px]">
                        {stellar ? (
                          <a className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground" href={explorer(o.network, 'account', s.funder)} target="_blank" rel="noreferrer" title={s.funder}>
                            {short(s.funder, 4, 4)} <ExternalLink className="size-3" />
                          </a>
                        ) : (
                          <span className="text-muted-foreground" title={s.funder}>{s.funder.startsWith('G') && s.funder.length === 56 ? short(s.funder, 4, 4) : s.funder.toLowerCase()}</span>
                        )}
                      </td>
                      <td className="py-2.5">
                        <Badge variant={s.status === 'open' ? 'signed' : s.status === 'closing' ? 'primary' : 'default'}>
                          {s.streaming && <span className="size-1.5 animate-pulse rounded-full bg-signed" />}
                          {s.streaming ? 'streaming' : s.status}
                        </Badge>
                      </td>
                      <td className="tabular hidden py-2.5 text-right font-mono text-xs lg:table-cell">{s.tokens.toLocaleString()}</td>
                      <td className="tabular whitespace-nowrap py-2.5 text-right font-mono text-xs">
                        <span className="text-primary">{fmtUnits(big(s.consumed), 5)}</span>
                        <span className="text-muted-foreground"> / {fmtUnits(big(s.deposit), 2)}</span>
                      </td>
                      <td className="tabular whitespace-nowrap py-2.5 text-right font-mono text-xs">
                        {s.status === 'closed' && s.closeTx && stellar ? (
                          <a className="inline-flex items-center gap-1 text-signed hover:underline" href={explorer(o.network, 'tx', s.closeTx)} target="_blank" rel="noreferrer">
                            {fmtUnits(big(s.paid ?? s.signed), 5)} <ExternalLink className="size-3" />
                          </a>
                        ) : (
                          <span className="text-signed">{fmtUnits(big(s.status === 'closed' ? (s.paid ?? s.signed) : s.signed), 5)}</span>
                        )}
                      </td>
                      <td className={cn('tabular whitespace-nowrap py-2.5 text-right font-mono text-xs', unsigned > 0n && s.status !== 'closed' ? 'text-danger' : 'text-muted-foreground')}>
                        {s.status === 'closed' ? '—' : fmtUnits(unsigned > 0n ? unsigned : 0n, 5)}
                      </td>
                      <td className="py-2.5 text-right"><CloseButton s={s} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

const DISHONEST_CHOICES = [10, 25, 50]

/** Demo switch: make this gateway over-report so the console can show the client refusing to pay. */
function DishonestToggle({ o }: { o: OperatorOverview }) {
  const s = useOperator()
  const [pct, setPct] = useState(o.overreportPct || DISHONEST_CHOICES[0]!)
  const on = o.overreportPct > 0
  if (o.network === 'stellar:pubnet') return null
  return (
    <div className={cn('rounded-md border px-3 py-2.5', on ? 'border-danger/40 bg-danger/10' : 'border-border bg-muted/40')}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">
          Dishonest demo
          <span className="block font-mono text-[10px] text-muted-foreground">{on ? `over-reporting completion tokens by ${o.overreportPct}%` : 'reports honestly'}</span>
        </span>
        <div className="flex items-center gap-2">
          <select
            value={pct}
            onChange={(e) => { const v = Number(e.target.value); setPct(v); if (on) void operator.setDishonest(v) }}
            aria-label="How much to over-report"
            disabled={!!s.busy}
            className="h-8 rounded-md border border-input bg-background px-2 font-mono text-[11px] outline-none focus:border-primary"
          >
            {DISHONEST_CHOICES.map((p) => <option key={p} value={p}>+{p}%</option>)}
          </select>
          <Switch checked={on} onCheckedChange={(v) => void operator.setDishonest(v ? pct : 0)} label="Over-report tokens (dishonest demo)" />
        </div>
      </div>
      <p className="mt-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
        New answers claim and bill more tokens than were sent. Clients on the Meter SDK refuse to sign and close the channel; watch the console's Audit panel.
      </p>
    </div>
  )
}

function GatewayCard({ o }: { o: OperatorOverview }) {
  const unit = o.shown ?? o.asset?.code ?? 'XLM'
  const now = useOperator().updatedAt ?? o.startedAt
  const rows: [string, React.ReactNode][] = [
    ['payee', o.channelMode === 'stellar'
      ? <a className="inline-flex items-center gap-1 hover:text-foreground" href={explorer(o.network, 'account', o.payee)} target="_blank" rel="noreferrer">{short(o.payee, 6, 6)} <ExternalLink className="size-3" /></a>
      : <span title={o.payee}>{short(o.payee, 6, 6)} (simulated)</span>],
    ['network', `${o.network} · ${o.channelMode} channels`],
    ['priced in', o.asset?.issuer ? `${o.asset.code} · issuer ${short(o.asset.issuer, 4, 4)}` : 'XLM (native)'],
    ...(o.assets && o.assets.length > 1 ? [['figures in', `${unit} (totals are per asset)`] as [string, React.ReactNode]] : []),
    ['credit window W', `${fmtUnits(big(o.window), 5)} ${o.asset?.code ?? 'XLM'} · ${o.windowTokens} tokens`],
    ['idle close', `after ${duration(o.idleCloseMs)}`],
    ['up for', duration(now - o.startedAt)],
  ]
  return (
    <Card>
      <CardHeader><CardTitle>Gateway</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <dl className="space-y-2 font-mono text-[11px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="truncate text-right text-foreground/90">{v}</dd>
            </div>
          ))}
        </dl>
        <DishonestToggle o={o} />
        <div>
          <p className="mb-2 font-mono text-[10px] text-muted-foreground">providers</p>
          <div className="flex flex-wrap gap-1.5">
            {o.providers.map((p) => (
              <Badge key={p.id} variant={p.enabled ? 'signed' : 'default'} title={p.enabled ? 'serving models' : p.hint}>
                {p.label}{!p.enabled && ' · off'}
              </Badge>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function Overview({ o }: { o: OperatorOverview }) {
  const s = useOperator()
  const unit = o.shown ?? o.asset?.code ?? 'XLM'
  const t = o.totals
  const stellar = o.channelMode === 'stellar'
  const closed = t.sessions - t.openSessions
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="settled" value={fmtUnits(big(t.settled), 5)} unit={unit} tone="signed" sub={`${closed} closed channel${closed === 1 ? '' : 's'} · ${t.transactions} on-chain txs`} />
        <Tile
          label="owed in open channels"
          value={fmtUnits(big(t.pending), 5)}
          unit={unit}
          tone="primary"
          sub={<>signed, collected at close{big(t.unsigned) > 0n && <> · <span className="text-danger">{fmtUnits(big(t.unsigned), 5)} not yet signed</span></>}</>}
        >
          <CloseIdle />
        </Tile>
        {stellar ? (
          <Tile
            label="payee balance"
            value={s.balance === undefined ? '…' : s.balance === null ? '0' : fmtUnits(s.balance, 2)}
            unit={unit}
            sub={`${fmtUnits(big(t.openDeposits), 2)} ${unit} held in ${t.openSessions} open channel${t.openSessions === 1 ? '' : 's'}`}
          />
        ) : (
          <Tile label="open deposits" value={fmtUnits(big(t.openDeposits), 2)} unit={unit} sub={`${t.openSessions} open channel${t.openSessions === 1 ? '' : 's'} · simulated chain`} />
        )}
        <Tile label="tokens served" value={(t.promptTokens + t.completionTokens).toLocaleString()} sub={`${t.requests} requests · ${t.sessions} sessions · ${t.funders} wallet${t.funders === 1 ? '' : 's'}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Earned per day</CardTitle>
            <span className="font-mono text-[11px] text-muted-foreground">consumed · UTC</span>
          </CardHeader>
          <CardContent><DailyBars days={o.byDay.map((d) => ({ day: d.day, amount: d.revenue, tokens: d.tokens, requests: d.requests }))} noun="earned" unit={unit} /></CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>By model</CardTitle>
            <span className="font-mono text-[11px] text-muted-foreground">all time</span>
          </CardHeader>
          <CardContent><RevenueByModel o={o} /></CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ModelsCard o={o} />
        <GatewayCard o={o} />
      </div>

      <SessionsCard o={o} />
    </div>
  )
}

function Gate() {
  const s = useOperator()
  const [token, setToken] = useState('')
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }} className="mx-auto max-w-md py-16 text-center">
      <p className="font-display text-3xl font-semibold tracking-tight">Run your gateway.</p>
      <p className="mx-auto mt-3 text-sm text-muted-foreground">
        Revenue, open channels, models and prices for {s.gatewayUrl.replace(/^https?:\/\//, '')}. Paste the gateway's <code className="font-mono text-foreground">ADMIN_TOKEN</code> from its <code className="font-mono text-foreground">.env</code>; it stays in this tab only.
      </p>
      <form onSubmit={(e) => { e.preventDefault(); void operator.connect(token) }} className="mt-8 flex gap-2">
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="Admin token"
          aria-label="Admin token"
          className="h-11 flex-1 rounded-full border border-input bg-background px-4 font-mono text-sm outline-none transition-[border-color,box-shadow] focus:border-primary focus:ring-2 focus:ring-ring/30"
        />
        <Button type="submit" disabled={!token.trim() || !!s.busy}>
          {s.busy === 'connect' ? <Loader2 className="animate-spin" /> : <KeyRound />} Open
        </Button>
      </form>
      <p className="mt-4 font-mono text-[10px] text-muted-foreground">No token yet? Set ADMIN_TOKEN (24+ characters) in the gateway's .env and restart it. <code>pnpm demo</code> makes one.</p>
    </motion.div>
  )
}

export default function Operator() {
  const s = useOperator()
  useEffect(() => {
    window.scrollTo(0, 0)
    operator.start()
    return operator.stop
  }, [])
  const o = s.token ? s.overview : null

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <a href="#top" className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Back to landing page">
            <ArrowLeft className="size-4" />
          </a>
          <Logo />
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">/ operator</span>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={o ? 'signed' : 'default'} className="max-w-[40vw] truncate" title={s.gatewayUrl}>{s.gatewayUrl.replace(/^https?:\/\//, '')}</Badge>
          {o && <Badge variant="primary" className="hidden sm:inline-flex">{o.network.replace('stellar:', '')} · {o.channelMode}</Badge>}
          {s.token && (
            <Button size="sm" variant="ghost" className="h-8 px-3 text-xs" onClick={operator.signOut} title="Forget the admin token in this tab">
              <LogOut /> Lock
            </Button>
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Operator dashboard</h1>
            <p className="text-sm text-muted-foreground">What this gateway earned, what it is owed, and the models it serves.</p>
          </div>
          {o && (
            <div className="flex items-center gap-2">
              <AssetTabs assets={o.assets} shown={o.shown} onPick={operator.setAsset} disabled={!!s.busy} />
              <span className="font-mono text-[10px] text-muted-foreground">{s.updatedAt ? `updated ${new Date(s.updatedAt).toLocaleTimeString()}` : ''}</span>
              <Button size="sm" variant="outline" onClick={() => void operator.refresh()} disabled={!!s.busy}>
                <RefreshCw className={cn(s.busy === 'refresh' && 'animate-spin')} /> Refresh
              </Button>
            </div>
          )}
        </div>
        {(s.error || s.notice) && (
          <div role={s.error ? 'alert' : 'status'} className={cn('flex items-start justify-between gap-3 rounded-md border px-4 py-2.5 text-sm', s.error ? 'border-danger/30 bg-danger/10 text-danger' : 'border-signed/30 bg-signed/10 text-signed')}>
            <span>{s.error ?? s.notice}</span>
            <button className="font-mono text-[11px] underline-offset-4 hover:underline" onClick={operator.clearMessages}>dismiss</button>
          </div>
        )}
        {o ? <Overview o={o} /> : s.token ? <div className="flex justify-center py-24 text-muted-foreground"><Loader2 className="animate-spin" /></div> : <Gate />}
      </main>
    </div>
  )
}
