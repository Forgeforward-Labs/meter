/**
 * Passing a receipt from the console to the verify page, and saving one as a file.
 * The bundle holds the answer and prompt it covers, so it stays in this tab
 * (sessionStorage) and in files the user chooses to save; it never goes in a URL.
 */
import type { ReceiptBundle } from '@meter/protocol'

const KEY = 'meter.receipt'

export function openInVerifier(b: ReceiptBundle): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(b))
  } catch { /* storage unavailable: the page starts empty and the user can paste or load the file */ }
  window.location.hash = '#verify'
}

/** The receipt the console handed over, pretty-printed, or ''. */
export function handedReceipt(): string {
  try {
    const s = sessionStorage.getItem(KEY)
    return s ? JSON.stringify(JSON.parse(s) as unknown, null, 2) : ''
  } catch {
    return ''
  }
}

/** Forget the handed-over receipt once the page has it, so a later visit starts empty. */
export function clearHandedReceipt(): void {
  try {
    sessionStorage.removeItem(KEY)
  } catch { /* nothing stored */ }
}

export function downloadReceipt(b: ReceiptBundle): void {
  const blob = new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `meter-receipt-${b.receipt.request.replace(/^chatcmpl-/, '').slice(0, 12)}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
