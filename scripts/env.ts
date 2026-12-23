import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const ENV_PATH = resolve(import.meta.dirname, '..', '.env')

export function readEnv(): Record<string, string> {
  if (!existsSync(ENV_PATH)) return {}
  const out: Record<string, string> = {}
  for (const line of readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (m) out[m[1]!] = m[2]!
  }
  return out
}

/** Merge values into .env (git-ignored), keeping comments and unrelated keys. */
export function writeEnv(values: Record<string, string>): void {
  const lines = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8').split('\n') : []
  const seen = new Set<string>()
  const next = lines.map((line) => {
    const m = /^\s*([A-Z0-9_]+)\s*=/.exec(line)
    if (m && m[1]! in values) {
      seen.add(m[1]!)
      return `${m[1]}=${values[m[1]!]}`
    }
    return line
  })
  for (const [k, v] of Object.entries(values)) if (!seen.has(k)) next.push(`${k}=${v}`)
  writeFileSync(ENV_PATH, `${next.join('\n').replace(/\n+$/, '')}\n`, { mode: 0o600 })
}

export const explorer = (kind: 'tx' | 'contract' | 'account', id: string) => `https://stellar.expert/explorer/testnet/${kind}/${id}`
