/**
 * The models this gateway serves: the configured list, with the operator's changes
 * (prices and pauses, kept in the database) applied on top.
 *
 * A session's prices are fixed when it opens, so a price change reaches new sessions
 * only. A paused model leaves discovery and refuses new requests, open sessions included.
 * The credit window W stays what it was at startup, in base units.
 */
import { MeterError, type ModelUpdate } from '@meter/protocol'
import type { ModelConfig } from './config'
import type { Store } from './store'

/** 1000 XLM per 1k tokens: far above any sane price, low enough to catch a typo in base units */
const MAX_PRICE_1K = 10_000_000_000n

export interface ModelState extends ModelConfig {
  enabled: boolean
  config: ModelConfig
  overridden: boolean
}

export class ModelRegistry {
  private state = new Map<string, ModelState>()

  constructor(private readonly configured: ModelConfig[], private readonly store: Store, private readonly now: () => number = Date.now) {
    for (const m of configured) this.state.set(m.id, { ...m, enabled: true, config: m, overridden: false })
    for (const o of store.modelOverrides()) {
      const m = this.state.get(o.model)
      if (!m) continue // a model no longer configured: its override waits until it comes back
      this.state.set(o.model, {
        ...m,
        priceIn1k: o.price_in_1k !== null ? BigInt(o.price_in_1k) : m.priceIn1k,
        priceOut1k: o.price_out_1k !== null ? BigInt(o.price_out_1k) : m.priceOut1k,
        enabled: o.enabled === 1,
        overridden: true,
      })
    }
  }

  /** Every configured model, paused ones included, in configuration order. */
  all(): ModelState[] {
    return this.configured.map((m) => this.state.get(m.id)!)
  }

  /** What discovery offers and new sessions are priced with. */
  active(): ModelConfig[] {
    return this.all().filter((m) => m.enabled)
  }

  get(id: string): ModelState | undefined {
    return this.state.get(id)
  }

  update(u: ModelUpdate): ModelState {
    const m = this.state.get(u.model)
    if (!m) throw new MeterError('model_not_found', `unknown model ${u.model}`)
    if (u.reset) {
      this.store.deleteModelOverride(m.id)
      const fresh: ModelState = { ...m.config, enabled: true, config: m.config, overridden: false }
      this.state.set(m.id, fresh)
      return fresh
    }
    const price = (v: string | undefined, current: bigint): bigint => {
      if (v === undefined) return current
      if (!/^\d+$/.test(v)) throw new MeterError('bad_request', 'prices are whole base units (1 XLM = 10000000)')
      const n = BigInt(v)
      if (n > MAX_PRICE_1K) throw new MeterError('bad_request', `price above ${MAX_PRICE_1K} base units per 1k tokens`)
      return n
    }
    const next: ModelState = {
      ...m,
      priceIn1k: price(u.priceIn1k, m.priceIn1k),
      priceOut1k: price(u.priceOut1k, m.priceOut1k),
      enabled: u.enabled ?? m.enabled,
    }
    const same = next.enabled && next.priceIn1k === m.config.priceIn1k && next.priceOut1k === m.config.priceOut1k
    if (same) {
      this.store.deleteModelOverride(m.id)
      next.overridden = false
    } else {
      this.store.setModelOverride({
        model: m.id,
        price_in_1k: next.priceIn1k === m.config.priceIn1k ? null : next.priceIn1k.toString(),
        price_out_1k: next.priceOut1k === m.config.priceOut1k ? null : next.priceOut1k.toString(),
        enabled: next.enabled ? 1 : 0,
        updated_at: this.now(),
      })
      next.overridden = true
    }
    this.state.set(m.id, next)
    return next
  }
}
