import { pino, type Logger } from 'pino'

export type { Logger }

export function createLogger(level: string): Logger {
  return pino({
    level,
    // Never log secrets or signatures.
    redact: { paths: ['*.secret', '*.secretKey', '*.signature', '*.apiKey', 'req.headers.authorization'], censor: '[redacted]' },
  })
}
