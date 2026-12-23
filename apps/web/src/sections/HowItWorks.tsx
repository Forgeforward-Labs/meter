import { useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useGSAP } from '@gsap/react'
import { cn } from '@/lib/utils'

gsap.registerPlugin(ScrollTrigger, useGSAP)

const STEPS = [
  {
    k: 'Open',
    title: 'Deposit once',
    body: 'Your client deploys a one-way-channel contract on Stellar with a deposit and a commitment key, then registers it with the gateway. That is the first of two transactions.',
  },
  {
    k: 'Stream',
    title: 'Tokens arrive, metered',
    body: 'The gateway streams OpenAI-format chunks and sends a meter event every 32 tokens with the running cost U. Your client counts the tokens it actually received.',
  },
  {
    k: 'Commit',
    title: 'Sign what you counted',
    body: 'If the count matches, the client signs a cumulative commitment S off-chain. The gateway verifies it by simulation and never streams more than one credit window ahead.',
  },
  {
    k: 'Settle',
    title: 'Close in one transaction',
    body: 'On close, the contract pays the gateway S and returns D − S to you. Two transactions for the whole session, however many tokens it streamed.',
  },
]

/* --- diagram ------------------------------------------------------------ */

const N = { client: { x: 40, y: 50 }, gateway: { x: 330, y: 50 }, chain: { x: 160, y: 250 } }
const BW = 150
const BH = 74

function Flow({ from, to, color, active, count = 5, dur = 1.6 }: {
  from: [number, number]; to: [number, number]; color: string; active: boolean; count?: number; dur?: number
}) {
  const reduced = useReducedMotion()
  return (
    <g style={{ opacity: active ? 1 : 0, transition: 'opacity .4s' }}>
      <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke={color} strokeOpacity={0.25} strokeDasharray="2 5" />
      {active && !reduced &&
        Array.from({ length: count }).map((_, i) => (
          <motion.circle
            key={i}
            r={3.2}
            cx={from[0]}
            cy={from[1]}
            fill={color}
            initial={{ x: 0, y: 0, opacity: 0 }}
            animate={{ x: to[0] - from[0], y: to[1] - from[1], opacity: [0, 1, 1, 0] }}
            transition={{ duration: dur, repeat: Infinity, delay: (i * dur) / count, ease: 'linear' }}
          />
        ))}
    </g>
  )
}

function Box({ x, y, title, sub, lit, accent = '#ffd23f', w = BW }: { x: number; y: number; title: string; sub: string; lit: boolean; accent?: string; w?: number }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={BH} rx={12} fill={lit ? accent : '#0e1015'} fillOpacity={lit ? 0.1 : 1}
        stroke={lit ? accent : '#2a2f3a'} strokeWidth={lit ? 1.5 : 1} style={{ transition: 'all .4s' }} />
      <text x={x + 16} y={y + 30} fill="#ece9e1" fontSize="15" fontWeight={600} fontFamily="Bricolage Grotesque Variable">{title}</text>
      <text x={x + 16} y={y + 52} fill="#8d9098" fontSize="11.5" fontFamily="JetBrains Mono Variable">{sub}</text>
    </g>
  )
}

export function Diagram({ step }: { step: number }) {
  const chainLabel = ['deposit D locked', 'idle · no transactions', 'idle · no transactions', 'pay S · refund D − S'][step]
  return (
    <svg viewBox="0 0 520 350" className="w-full" role="img" aria-label={`Meter flow, step ${step + 1}: ${STEPS[step].title}`}>
      {/* tokens: gateway → client (lower lane) */}
      <Flow from={[N.gateway.x, 104]} to={[N.client.x + BW, 104]} color="#ffd23f" active={step === 1 || step === 2} count={7} dur={1.4} />
      {/* commitments: client → gateway (upper lane) */}
      <Flow from={[N.client.x + BW, 70]} to={[N.gateway.x, 70]} color="#7fe3c6" active={step === 2} count={3} dur={1.8} />
      {/* open: client → chain */}
      <Flow from={[N.client.x + 75, N.client.y + BH]} to={[N.chain.x + 50, N.chain.y]} color="#ffd23f" active={step === 0} count={3} />
      {/* settle: gateway → chain */}
      <Flow from={[N.gateway.x + 75, N.gateway.y + BH]} to={[N.chain.x + 150, N.chain.y]} color="#7fe3c6" active={step === 3} count={3} />

      <Box x={N.client.x} y={N.client.y} title="Client" sub="agent + SDK" lit={step !== 3} />
      <Box x={N.gateway.x} y={N.gateway.y} title="Gateway" sub="meters tokens" lit={step === 1 || step === 2} />
      <Box x={N.chain.x} y={N.chain.y} title="Stellar" sub={chainLabel} lit={step === 0 || step === 3} accent={step === 3 ? '#7fe3c6' : '#ffd23f'} w={200} />

      <g fontFamily="JetBrains Mono Variable" fontSize="11">
        <text x={260} y={36} textAnchor="middle" fill="#7fe3c6" style={{ opacity: step === 2 ? 1 : 0, transition: 'opacity .4s' }}>signed commitments →</text>
        <text x={260} y={150} textAnchor="middle" fill="#ffd23f" style={{ opacity: step === 1 || step === 2 ? 1 : 0, transition: 'opacity .4s' }}>← tokens + meter events</text>
      </g>
    </svg>
  )
}

/* --- section ------------------------------------------------------------ */

export function HowItWorks() {
  const root = useRef<HTMLElement>(null)
  const pin = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState(0)

  useGSAP(
    () => {
      const mm = gsap.matchMedia()
      mm.add('(min-width: 1024px) and (prefers-reduced-motion: no-preference)', () => {
        ScrollTrigger.create({
          trigger: pin.current,
          start: 'top top',
          end: () => `+=${window.innerHeight * 3}`,
          pin: true,
          scrub: true,
          onUpdate: (self) => {
            setStep(Math.min(3, Math.floor(self.progress * 4)))
            if (bar.current) bar.current.style.transform = `scaleY(${self.progress})`
          },
        })
      })
      return () => mm.revert()
    },
    { scope: root },
  )

  return (
    <section id="how" ref={root} className="relative border-t border-border">
      {/* desktop: pinned, scroll-scrubbed */}
      <div ref={pin} className="hidden min-h-screen items-center lg:motion-safe:flex">
        <div className="mx-auto grid w-full max-w-6xl grid-cols-[0.9fr_1.1fr] items-center gap-16 px-8">
          <div className="relative">
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-primary">How it works</p>
            <div className="mt-8 flex gap-8">
              <div className="relative w-px bg-border">
                <div ref={bar} className="absolute inset-0 origin-top bg-primary" style={{ transform: 'scaleY(0)' }} />
              </div>
              <div className="min-h-[300px] flex-1">
                <ol className="mb-8 flex gap-4 font-mono text-xs">
                  {STEPS.map((s, i) => (
                    <li key={s.k} className={cn('transition-colors duration-300', i === step ? 'text-foreground' : 'text-muted-foreground/60')}>
                      0{i + 1} {s.k}
                    </li>
                  ))}
                </ol>
                <AnimatePresence mode="wait">
                  <motion.div
                    key={step}
                    initial={{ opacity: 0, y: 18 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -18 }}
                    transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <h3 className="font-display text-5xl font-semibold tracking-[-0.03em]">{STEPS[step].title}</h3>
                    <p className="mt-5 max-w-md text-lg leading-relaxed text-muted-foreground">{STEPS[step].body}</p>
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-card/40 p-6">
            <Diagram step={step} />
          </div>
        </div>
      </div>

      {/* mobile + reduced motion: stacked steps */}
      <div className="mx-auto max-w-6xl px-5 py-28 sm:px-8 lg:motion-safe:hidden">
        <p className="font-mono text-xs uppercase tracking-[0.16em] text-primary">How it works</p>
        <div className="mt-10 space-y-16">
          {STEPS.map((s, i) => (
            <div key={s.k}>
              <p className="font-mono text-xs text-muted-foreground">0{i + 1} {s.k}</p>
              <h3 className="mt-2 font-display text-3xl font-semibold tracking-tight">{s.title}</h3>
              <p className="mt-3 text-muted-foreground">{s.body}</p>
              <div className="mt-6 rounded-xl border border-border bg-card/40 p-4"><Diagram step={i} /></div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
