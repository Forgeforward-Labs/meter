export interface ChannelInfo {
  channel: string
  funder: string
  recipient: string
  token: string
  /** current balance held by the contract (the deposit D at open) */
  balance: bigint
  /** null if the adapter cannot read it on-chain; then the client-declared key is used */
  commitmentKey: string | null
  /** ledgers the funder waits after close_start before refund; null if unknown (local) */
  refundWaitingPeriod: number | null
  /** true once close has started or settled on-chain */
  closing: boolean
}

export interface ChannelAdapter {
  readonly mode: 'local' | 'stellar'
  readonly wasmHash: string | null
  read(channel: string): Promise<ChannelInfo>
  /** Bytes the contract's prepare_commitment(amount) returns; the client's signature must cover them. */
  commitmentBytes(channel: string, amount: bigint): Promise<Uint8Array>
  /** Submit close(amount, signature). Returns the transaction hash. */
  close(channel: string, amount: bigint, signatureHex: string): Promise<string>
}
