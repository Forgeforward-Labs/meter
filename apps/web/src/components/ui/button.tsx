import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium transition-[transform,background-color,color,box-shadow] duration-200 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-[0_0_0_1px_rgba(255,210,63,0.4),0_10px_30px_-10px_rgba(255,210,63,0.6)] hover:bg-[#ffdc66]',
        outline: 'border border-border bg-card/40 text-foreground backdrop-blur hover:bg-muted',
        ghost: 'text-muted-foreground hover:bg-muted hover:text-foreground',
        signed: 'bg-signed text-primary-foreground hover:brightness-110',
        danger: 'border border-danger/40 text-danger hover:bg-danger/10',
      },
      size: {
        default: 'h-11 px-5 text-sm',
        sm: 'h-9 px-4 text-sm',
        lg: 'h-12 px-6 text-[15px]',
        icon: 'size-9',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
  href?: string
}

export function Button({ className, variant, size, href, ...props }: ButtonProps) {
  const cls = cn(buttonVariants({ variant, size }), className)
  if (href) {
    return <a href={href} className={cls}>{props.children}</a>
  }
  return <button className={cls} {...props} />
}

export { buttonVariants }
