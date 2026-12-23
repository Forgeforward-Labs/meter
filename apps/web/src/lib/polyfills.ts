// @stellar/stellar-sdk and @meter/protocol use Node's Buffer. Must be imported before them.
import { Buffer } from 'buffer'

const g = globalThis as unknown as { Buffer?: typeof Buffer; global?: unknown }
g.Buffer ??= Buffer
g.global ??= globalThis
