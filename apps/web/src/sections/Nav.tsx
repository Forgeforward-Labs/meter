import { motion, useMotionValueEvent, useScroll } from 'motion/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function Logo({ className }: { className?: string }) {
  return (
    <a href="#top" className={cn('flex items-center gap-2.5', className)} aria-label="Meter home">
      <svg viewBox="0 0 28 28" className="size-7" aria-hidden>
        <circle cx="14" cy="14" r="12" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="1.5" />
        <path d="M14 2a12 12 0 0 1 11.4 15.7" fill="none" stroke="#ffd23f" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="14" cy="14" r="3" fill="#ffd23f" />
      </svg>
      <span className="font-display text-lg font-semibold tracking-tight">Meter</span>
    </a>
  )
}

export function Nav() {
  const { scrollY } = useScroll()
  const [scrolled, setScrolled] = useState(false)
  useMotionValueEvent(scrollY, 'change', (v) => setScrolled(v > 24))

  return (
    <motion.header
      initial={{ y: -20, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.7, delay: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="fixed inset-x-0 top-0 z-50"
    >
      <div
        className={cn(
          'mx-auto mt-3 flex max-w-6xl items-center justify-between rounded-[18px] px-4 py-2 transition-[background-color,border-color,backdrop-filter] duration-300 sm:px-5',
          scrolled ? 'border border-border bg-background/70 backdrop-blur-xl' : 'border border-transparent',
        )}
      >
        <Logo />
        <nav className="hidden items-center gap-1 text-sm md:flex" aria-label="Sections">
          {[
            ['#how', 'How it works'],
            ['#window', 'Credit window'],
            ['#trust', 'Guarantees'],
            ['#dropin', 'Drop-in'],
            ['#dashboard', 'Dashboard'],
            ['#operator', 'Operator'],
          ].map(([href, label]) => (
            <a key={href} href={href} className="rounded-lg px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground">
              {label}
            </a>
          ))}
        </nav>
        <Button href="#console" size="sm">Open console</Button>
      </div>
    </motion.header>
  )
}
