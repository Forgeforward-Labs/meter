import { memo, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { Check, Copy } from 'lucide-react'

/** Plain text of a rendered node tree (for the copy button: highlight.js wraps code in spans). */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && 'props' in node) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

function CodeBlock({ children, ...rest }: ComponentPropsWithoutRef<'pre'>) {
  const [copied, setCopied] = useState(false)
  const code = Array.isArray(children) ? children[0] : children
  const className = (code && typeof code === 'object' && 'props' in code ? (code.props as { className?: string }).className : '') ?? ''
  const lang = /language-([\w-]+)/.exec(className)?.[1]
  const copy = async () => {
    await navigator.clipboard.writeText(textOf(children).replace(/\n$/, ''))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="group my-3 overflow-hidden rounded-lg border border-border bg-background/70">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
        <span>{lang ?? 'code'}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 normal-case tracking-normal transition-colors hover:bg-muted hover:text-foreground"
          aria-label="Copy code"
        >
          {copied ? <><Check className="size-3" /> copied</> : <><Copy className="size-3" /> copy</>}
        </button>
      </div>
      <pre {...rest} className="overflow-x-auto px-4 py-3 font-mono text-[13px] leading-relaxed">{children}</pre>
    </div>
  )
}

const components: Components = {
  pre: CodeBlock,
  // Inline vs block styling lives in CSS (.md :not(pre) > code): a fence without a language has no class to tell them apart.
  code: ({ className, children, ...rest }) => <code className={className} {...rest}>{children}</code>,
  a: ({ children, ...rest }) => (
    <a {...rest} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-4 hover:opacity-80">{children}</a>
  ),
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 marker:text-muted-foreground">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 marker:text-muted-foreground">{children}</ol>,
  li: ({ children }) => <li className="pl-1">{children}</li>,
  h1: ({ children }) => <h3 className="mt-4 mb-2 font-display text-xl font-semibold">{children}</h3>,
  h2: ({ children }) => <h3 className="mt-4 mb-2 font-display text-lg font-semibold">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-3 mb-1.5 font-display text-base font-semibold">{children}</h4>,
  h4: ({ children }) => <h5 className="mt-3 mb-1 font-semibold">{children}</h5>,
  blockquote: ({ children }) => <blockquote className="my-2 border-l-2 border-primary/50 pl-3 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="my-4 border-border" />,
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-border bg-muted/50 px-3 py-1.5 text-left font-medium">{children}</th>,
  td: ({ children }) => <td className="border-b border-border/60 px-3 py-1.5">{children}</td>,
}

/** Renders model output as GitHub-flavoured Markdown with highlighted code. Safe for partial (streaming) text. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md min-w-0">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false }]]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
