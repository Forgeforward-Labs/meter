import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { ArrowLeft, Download, Droplets, ExternalLink, KeyRound, LifeBuoy, Loader2, LogOut, MessageSquare, RefreshCw, Wallet } from 'lucide-react'
import { XLM, assetContract, assetOf, type Discovery, type DeveloperOverview, type DeveloperSession } from '@meter/protocol'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Logo } from '@/sections/Nav'
import { DailyBars } from '@/components/DailyBars'
import { LEDGER_SECONDS, refundState, type ChannelOnChain } from '@meter/sdk'
import { developer, usageCsv, useDeveloper } from '@/lib/developer'
import { cn, fmtUnits, short } from '@/lib/utils'
import { AssetTabs } from '@/components/AssetTabs'

const ease = [0.16, 1, 0.3, 1] as const
const big = (s: string | null | undefined) => BigInt(s ?? '0')
const modelName = (id: string) => id.replace(/^(ollama|openrouter|claude|demo)\//, '')

function explorer(network: string | undefined, kind: 'tx' | 'contract' | 'account', id: string) {
  return `https://stellar.expert/explorer/${network === 'stellar:pubnet' ? 'public' : 'testnet'}/${kind}/${id}`
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`
  return new Date(ms).toLocaleDateString()
}

function Tile({ label, value, unit, sub, tone, children }: { label: string; value: string; unit?: string; sub?: string; tone?: 'primary' | 'signed'; children?: React.ReactNode }) {
  return (
    <Card className="flex flex-col">
      <CardContent className="flex flex-1 flex-col gap-1 pt-5">
        <p className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
          {tone && <span className={cn('size-2 rounded-full', tone === 'primary' ? 'bg-primary' : 'bg-signed')} />}
          {label}
        </p>
        <p className="tabular font-display text-2xl font-semibold tracking-tight">
          {value}
          {unit && <span className="ml-1.5 text-sm font-normal text-muted-foreground">{unit}</span>}
        </p>
        {sub && <p className="font-mono text-[10px] text-muted-foreground">{sub}</p>}
        {children && <div className="mt-auto pt-3">{children}</div>}
      </CardContent>
    </Card>
  )
}

function ModelTable({ o }: { o: DeveloperOverview }) {
  const dev = useDeveloper()
  const unit = dev.overview?.asset ?? assetOf(dev.discovery).code
  const total = o.byModel.reduce((s, m) => s + big(m.cost), 0n)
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
          const share = total > 0n ? Number((big(m.cost) * 1000n) / total) / 10 : 0
          return (
            <tr key={m.model} className="border-t border-border/60">
              <td className="py-2 pr-2">
                <span className="block truncate">{modelName(m.model)}</span>
                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-primary/70" style={{ width: `${share}%` }} />
                </span>
              </td>
              <td className="tabular py-2 text-right font-mono text-xs">{m.requests}</td>
              <td className="tabular py-2 text-right font-mono text-xs">{(m.promptTokens + m.completionTokens).toLocaleString()}</td>
              <td className="tabular py-2 pl-2 text-right font-mono text-xs">{fmtUnits(big(m.cost), 5)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function CloseButton({ s }: { s: DeveloperSession }) {
  const d = useDeveloper()
  const [armed, setArmed] = useState(false)
  const busy = d.busy === `close:${s.sessionId}`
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
      disabled={!!d.busy}
      onClick={() => (armed ? (setArmed(false), void developer.close(s.sessionId)) : setArmed(true))}
      title={s.streaming ? 'A response is streaming; closing ends it' : 'Pay the gateway what you signed and refund the rest to your wallet'}
    >
      {busy ? <><Loader2 className="animate-spin" /> Settling…</> : armed ? 'Confirm' : 'Close'}
    </Button>
  )
}

function SessionsTable({ o }: { o: DeveloperOverview }) {
  const stellar = o.channelMode === 'stellar'
  if (!o.sessions.length) {
    return (
      <div className="py-10 text-center">
        <p className="text-sm text-muted-foreground">No channels funded by this wallet on this gateway yet.</p>
        <Button href="#console" size="sm" className="mt-4"><MessageSquare /> Open one in the console</Button>
      </div>
    )
  }
  return (
    <div className="-mx-5 overflow-x-auto px-5">
      <table className="w-full min-w-[640px] text-sm [&_td]:px-2 [&_td:first-child]:pl-0 [&_td:last-child]:pr-0 [&_th]:px-2 [&_th:first-child]:pl-0 [&_th:last-child]:pr-0">
        <thead>
          <tr className="font-mono text-[10px] text-muted-foreground">
            <th className="pb-2 text-left font-normal">opened</th>
            <th className="pb-2 text-left font-normal">status</th>
            <th className="hidden pb-2 text-left font-normal lg:table-cell">models</th>
            <th className="pb-2 text-right font-normal">tokens</th>
            <th className="pb-2 text-right font-normal">spent / deposit</th>
            <th className="pb-2 text-right font-normal">refunded</th>
            {stellar && <th className="pb-2 text-left font-normal">on-chain</th>}
            <th className="pb-2"><span className="sr-only">actions</span></th>
          </tr>
        </thead>
        <tbody>
          {o.sessions.map((s) => {
            const left = big(s.deposit) - big(s.consumed)
            return (
              <tr key={s.sessionId} className="border-t border-border/60 align-middle">
                <td className="whitespace-nowrap py-2.5">
                  <span className="block">{ago(s.createdAt)}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">active {ago(s.lastActivityAt)}</span>
                </td>
                <td className="py-2.5">
                  <Badge variant={s.status === 'open' ? 'signed' : s.status === 'closing' ? 'primary' : 'default'}>
                    {s.streaming && <span className="size-1.5 animate-pulse rounded-full bg-signed" />}
                    {s.streaming ? 'streaming' : s.status}
                  </Badge>
                </td>
                <td className="hidden max-w-[150px] truncate py-2.5 text-xs text-muted-foreground lg:table-cell" title={s.models.join(', ')}>{s.models.map(modelName).join(', ') || '—'}</td>
                <td className="tabular py-2.5 text-right font-mono text-xs">{(s.promptTokens + s.completionTokens).toLocaleString()}</td>
                <td className="tabular whitespace-nowrap py-2.5 text-right font-mono text-xs">
                  <span className="text-primary">{fmtUnits(big(s.consumed), 5)}</span>
                  <span className="text-muted-foreground"> / {fmtUnits(big(s.deposit), 2)}</span>
                </td>
                <td className="tabular whitespace-nowrap py-2.5 text-right font-mono text-xs">
                  {s.status === 'closed'
                    ? fmtUnits(big(s.refunded), 5)
                    : <span className="text-muted-foreground" title="deposit not yet consumed">{fmtUnits(left, 4)} left</span>}
                </td>
                {stellar && (
                <td className="whitespace-nowrap py-2.5 font-mono text-[11px]">
                  {(
                    <span className="flex flex-col gap-0.5">
                      <a className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground" href={explorer(o.network, 'contract', s.channel)} target="_blank" rel="noreferrer">
                        channel {short(s.channel, 4, 4)} <ExternalLink className="size-3" />
                      </a>
                      {s.closeTx && (
                        <a className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground" href={explorer(o.network, 'tx', s.closeTx)} target="_blank" rel="noreferrer">
                          close {short(s.closeTx, 4, 4)} <ExternalLink className="size-3" />
                        </a>
                      )}
                      {s.status === 'closed' && !s.closeTx && <span className="text-muted-foreground" title="Opened without a zero commitment and nothing was signed, so the gateway submitted no close; reclaim the deposit through the channel's refund path">nothing signed</span>}
                    </span>
                  )}
                </td>
                )}
                <td className="py-2.5 text-right"><CloseButton s={s} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function download(o: DeveloperOverview, unit: string) {
  const url = URL.createObjectURL(new Blob([usageCsv(o, unit)], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `meter-usage-${o.account.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function Overview({ o }: { o: DeveloperOverview }) {
  const d = useDeveloper()
  const unit = d.overview?.asset ?? assetOf(d.discovery).code
  const testnet = o.network === 'stellar:testnet'
  const stellar = o.channelMode === 'stellar'
  const t = o.totals
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile
          label="wallet balance"
          value={d.balance === undefined ? '…' : d.balance === null ? '0' : fmtUnits(d.balance, 2)}
          unit="XLM"
          sub={d.balance === null ? 'account not on the network yet' : stellar ? 'native XLM, from Horizon' : 'not used by local channels'}
        >
          {testnet && (
            <Button size="sm" variant="outline" className="h-8 px-3 text-xs" disabled={!!d.busy} onClick={() => void developer.fund()}>
              {d.busy === 'fund' ? <Loader2 className="animate-spin" /> : <Droplets />} Fund with Friendbot
            </Button>
          )}
        </Tile>
        <Tile label="in open channels" value={fmtUnits(big(t.openRemaining), 4)} unit={unit} sub={`${t.openSessions} open · deposit not yet consumed`} tone="signed">
          <Button href="#console" size="sm" className="h-8 px-3 text-xs"><MessageSquare /> Open a channel</Button>
        </Tile>
        <Tile label="spent" value={fmtUnits(big(t.spent), 5)} unit={unit} sub={`${t.requests} requests · ${t.sessions} sessions`} tone="primary" />
        <Tile label="tokens" value={(t.promptTokens + t.completionTokens).toLocaleString()} sub={`${t.promptTokens.toLocaleString()} prompt · ${t.completionTokens.toLocaleString()} completion`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Spend per day</CardTitle>
            <span className="font-mono text-[11px] text-muted-foreground">UTC</span>
          </CardHeader>
          <CardContent><DailyBars days={o.byDay.map((d) => ({ day: d.day, amount: d.cost, tokens: d.tokens, requests: d.requests }))} noun="spent" unit={unit} /></CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>By model</CardTitle>
            <span className="font-mono text-[11px] text-muted-foreground">all time</span>
          </CardHeader>
          <CardContent><ModelTable o={o} /></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Channels{!stellar && <span className="ml-2 normal-case tracking-normal">· simulated chain</span>}</CardTitle>
          <div className="flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
            <span className="hidden sm:inline">settled {fmtUnits(big(t.settled), 5)} · refunded {fmtUnits(big(t.refunded), 4)} {unit}</span>
            <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => download(o, unit)} disabled={!o.sessions.length}>
              <Download className="size-3.5" /> CSV
            </button>
          </div>
        </CardHeader>
        <CardContent><SessionsTable o={o} /></CardContent>
      </Card>
    </div>
  )
}

/** What a channel holds: the gateway's asset, XLM, or (another token) just "units". */
function channelUnit(token: string, d: Discovery | null): string {
  if (!d) return ''
  if (token === d.token) return assetOf(d).code
  if (token === assetContract(XLM, d.network)) return 'XLM'
  return 'units'
}

function duration(ledgers: number): string {
  const m = Math.ceil((ledgers * LEDGER_SECONDS) / 60)
  return m < 60 ? `~${m} min` : `~${Math.round(m / 6) / 10} h`
}

function RecoveryRow({ c, network, known }: { c: ChannelOnChain; network: string | undefined; known: 'open' | 'closed' | 'unknown' | null }) {
  const d = useDeveloper()
  const unit = channelUnit(c.token, d.discovery)
  const st = refundState(c)
  const busyRefund = d.busy === `refund:${c.channel}`
  const busyWithdraw = d.busy === `withdraw:${c.channel}`
  return (
    <tr className="border-t border-border/60 align-middle">
      <td className="whitespace-nowrap py-2.5 font-mono text-[11px]">
        <a className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground" href={explorer(network, 'contract', c.channel)} target="_blank" rel="noreferrer">
          {short(c.channel, 4, 4)} <ExternalLink className="size-3" />
        </a>
      </td>
      <td className="tabular py-2.5 text-right font-mono text-xs">{fmtUnits(c.balance, 4)} {unit}</td>
      <td className="py-2.5 text-xs text-muted-foreground">
        {known === 'open' ? 'open on this gateway: close it above' : known === 'closed' ? 'gateway closed it without a signature' : known === 'unknown' ? 'not known to this gateway' : 'sign in to compare'}
      </td>
      <td className="py-2.5 text-xs">
        {st.kind === 'open' && <span className="text-muted-foreground">refund not started</span>}
        {st.kind === 'waiting' && <span title={`${st.ledgersLeft} ledgers to go`}>withdraw in {duration(st.ledgersLeft)}</span>}
        {st.kind === 'ready' && <span className="text-signed">ready to withdraw</span>}
      </td>
      <td className="py-2.5 text-right">
        {st.kind === 'open' && known !== 'open' && (
          <Button size="sm" variant="outline" className="h-8 px-3 text-xs" disabled={!!d.busy} onClick={() => void developer.startRefund(c.channel)}
            title={`Start the refund waiting period (${duration(c.refundWaitingPeriod)}). The gateway can still close with your last signature meanwhile.`}>
            {busyRefund ? <><Loader2 className="animate-spin" /> Waiting for the wallet…</> : 'Start refund'}
          </Button>
        )}
        {st.kind === 'ready' && (
          <Button size="sm" className="h-8 px-3 text-xs" disabled={!!d.busy} onClick={() => void developer.withdraw(c.channel)}>
            {busyWithdraw ? <><Loader2 className="animate-spin" /> Waiting for the wallet…</> : `Withdraw ${fmtUnits(c.balance, 2)} ${unit}`}
          </Button>
        )}
      </td>
    </tr>
  )
}

/**
 * Read from the chain, not the gateway: every channel this wallet funded that still holds
 * money. Works even if the gateway lost its records or is offline.
 */
function Recovery({ o }: { o: DeveloperOverview | null }) {
  const d = useDeveloper()
  const r = d.recovery
  if (!d.wallet || d.discovery?.channelMode === 'local') return null
  const knownOpen = new Set(o?.sessions.filter((s) => s.status !== 'closed').map((s) => s.channel))
  const knownClosed = new Set(o?.sessions.filter((s) => s.status === 'closed').map((s) => s.channel))
  const rows = r.channels ?? []
  // a channel the gateway has open is handled by the Close button; show it only once a refund has started
  const shown = rows.filter((c) => !knownOpen.has(c.channel) || refundState(c).kind !== 'open')
  if (r.channels && !shown.length && !r.error) return null
  const network = d.discovery?.network
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><LifeBuoy className="size-4" /> Deposits to recover</CardTitle>
        <button className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground hover:text-foreground" onClick={() => void developer.loadRecovery()} disabled={r.loading}>
          <RefreshCw className={cn('size-3.5', r.loading && 'animate-spin')} /> {r.checkedAt ? `checked ${ago(r.checkedAt)}` : 'check'}
        </button>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Channels your wallet funded that still hold money, read from the chain. If a gateway never closes one, you can get it back yourself:
          start the refund, wait out the channel's waiting period, then withdraw. Both steps are signed in your wallet; the gateway is not involved.
        </p>
        {r.error && <p className="text-sm text-danger">{r.error}</p>}
        {!r.channels && r.loading && <div className="flex justify-center py-6 text-muted-foreground"><Loader2 className="animate-spin" /></div>}
        {shown.length > 0 && (
          <div className="-mx-5 overflow-x-auto px-5">
            <table className="w-full min-w-[560px] text-sm [&_td]:px-2 [&_td:first-child]:pl-0 [&_td:last-child]:pr-0 [&_th]:px-2 [&_th:first-child]:pl-0 [&_th:last-child]:pr-0">
              <thead>
                <tr className="font-mono text-[10px] text-muted-foreground">
                  <th className="pb-2 text-left font-normal">channel</th>
                  <th className="pb-2 text-right font-normal">holds</th>
                  <th className="pb-2 text-left font-normal">gateway</th>
                  <th className="pb-2 text-left font-normal">refund</th>
                  <th className="pb-2"><span className="sr-only">actions</span></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => <RecoveryRow key={c.channel} c={c} network={network} known={!o ? null : knownOpen.has(c.channel) ? 'open' : knownClosed.has(c.channel) ? 'closed' : 'unknown'} />)}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function Gate() {
  const d = useDeveloper()
  const offline = d.gateway === 'offline'
  const step = !d.wallet ? 'connect' : 'sign-in'
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }} className="mx-auto max-w-lg py-16 text-center">
      <p className="font-display text-3xl font-semibold tracking-tight">
        {offline ? 'Gateway offline.' : step === 'connect' ? 'Your usage, by wallet.' : 'Sign in with your wallet.'}
      </p>
      <p className="mx-auto mt-3 max-w-md text-sm text-muted-foreground">
        {offline
          ? <>No answer from {d.gatewayUrl}. Start it, or pick another gateway in the console.</>
          : step === 'connect'
            ? 'See what the channels you funded on this gateway spent, token by token, what came back to you, and close any that are still open.'
            : 'Your wallet signs a sign-in challenge (SEP-10). It is a transaction that is never submitted, so it moves nothing. The sign-in lasts an hour in this tab.'}
      </p>
      {!offline && (
        <div className="mt-8 flex justify-center">
          {step === 'connect' ? (
            <Button onClick={() => void developer.connect()} disabled={!d.discovery || !!d.busy}>
              {d.busy === 'connect' ? <Loader2 className="animate-spin" /> : <Wallet />} Connect wallet
            </Button>
          ) : (
            <Button onClick={() => void developer.signIn()} disabled={!d.discovery || !!d.busy}>
              {d.busy === 'sign-in' ? <><Loader2 className="animate-spin" /> Waiting for the wallet…</> : <><KeyRound /> Sign in as {short(d.wallet!.address, 4, 4)}</>}
            </Button>
          )}
        </div>
      )}
      {step === 'connect' && !offline && <p className="mt-4 font-mono text-[10px] text-muted-foreground">Freighter (Varial), xBull, Albedo, LOBSTR, Hana or Rabet</p>}
    </motion.div>
  )
}

export default function Dashboard() {
  const d = useDeveloper()
  useEffect(() => {
    window.scrollTo(0, 0)
    void developer.start()
    return developer.stop
  }, [])
  const o = d.token && d.overview?.account === d.wallet?.address ? d.overview : null

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <a href="#top" className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="Back to landing page">
            <ArrowLeft className="size-4" />
          </a>
          <Logo />
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">/ dashboard</span>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={d.gateway === 'online' ? 'signed' : d.gateway === 'offline' ? 'danger' : 'default'} className="max-w-[40vw] truncate" title={d.gatewayUrl}>
            {d.gatewayUrl.replace(/^https?:\/\//, '')}
          </Badge>
          {d.discovery && <Badge variant="primary" className="hidden sm:inline-flex">{d.discovery.network.replace('stellar:', '')}</Badge>}
          {d.wallet && (
            <Button size="sm" variant="ghost" className="h-8 px-3 font-mono text-xs" onClick={() => void developer.disconnect()} title="Disconnect wallet">
              {short(d.wallet.address, 4, 4)} <LogOut />
            </Button>
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Developer dashboard</h1>
            <p className="text-sm text-muted-foreground">Balance, usage and channels for the wallet that funds them.</p>
          </div>
          {o && (
            <div className="flex items-center gap-2">
              <AssetTabs assets={o.assets} shown={o.asset} onPick={developer.setAsset} disabled={!!d.busy} />
              <span className="font-mono text-[10px] text-muted-foreground">{d.updatedAt ? `updated ${ago(d.updatedAt)}` : ''}</span>
              <Button size="sm" variant="outline" onClick={() => void developer.refresh()} disabled={!!d.busy}>
                <RefreshCw className={cn(d.busy === 'refresh' && 'animate-spin')} /> Refresh
              </Button>
              <Button size="sm" variant="ghost" onClick={developer.signOut}>Sign out</Button>
            </div>
          )}
        </div>
        {d.error && (
          <div role="alert" className="flex items-start justify-between gap-3 rounded-md border border-danger/30 bg-danger/10 px-4 py-2.5 text-sm text-danger">
            <span>{d.error}</span>
            <button className="font-mono text-[11px] underline-offset-4 hover:underline" onClick={() => developer.clearError()}>dismiss</button>
          </div>
        )}
        {o ? <Overview o={o} /> : d.token && d.gateway !== 'offline' ? (
          <div className="flex justify-center py-24 text-muted-foreground"><Loader2 className="animate-spin" /></div>
        ) : (
          <Gate />
        )}
        <Recovery o={o} />
      </main>
    </div>
  )
}
