import { useReducedMotion } from 'motion/react'
import { useSmoothScroll } from '@/lib/useSmoothScroll'
import { Nav } from '@/sections/Nav'
import { Hero } from '@/sections/Hero'
import { Problem } from '@/sections/Problem'
import { HowItWorks } from '@/sections/HowItWorks'
import { CreditWindow } from '@/sections/CreditWindow'
import { Guarantees } from '@/sections/Guarantees'
import { DropIn } from '@/sections/DropIn'
import { Audience } from '@/sections/Audience'
import { Stack, CTA, Footer } from '@/sections/Closing'

export default function Landing() {
  const reduced = useReducedMotion()
  useSmoothScroll(!reduced)
  return (
    <>
      <Nav />
      <main>
        <Hero />
        <Problem />
        <HowItWorks />
        <CreditWindow />
        <Guarantees />
        <DropIn />
        <Audience />
        <Stack />
        <CTA />
      </main>
      <Footer />
    </>
  )
}
