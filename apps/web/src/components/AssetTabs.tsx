import { cn } from '@/lib/utils'

/**
 * Which asset's figures a dashboard shows, on a gateway paid in several. Totals in
 * different assets are never added together, so each gets its own view.
 */
export function AssetTabs({ assets, shown, onPick, disabled }: { assets?: { code: string }[] | undefined; shown?: string | undefined; onPick: (code: string) => void; disabled?: boolean }) {
  if (!assets || assets.length < 2) return null
  return (
    <div role="tablist" aria-label="Figures in" className="inline-flex gap-1 rounded-full border border-border bg-muted/40 p-1 font-mono text-[11px]">
      {assets.map((a) => (
        <button
          key={a.code}
          type="button"
          role="tab"
          aria-selected={shown === a.code}
          disabled={disabled}
          onClick={() => onPick(a.code)}
          className={cn('rounded-full px-3 py-1 transition-colors', shown === a.code ? 'bg-primary/15 text-primary ring-1 ring-primary/30' : 'text-muted-foreground hover:text-foreground')}
        >
          {a.code}
        </button>
      ))}
    </div>
  )
}
