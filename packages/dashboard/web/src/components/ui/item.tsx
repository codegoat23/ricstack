import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const itemVariants = cva(
  'group/item flex flex-wrap items-center rounded-lg border text-xs transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-transparent',
        outline: 'border-border bg-card text-card-foreground',
        muted: 'border-border/60 bg-muted/40 text-card-foreground',
      },
      size: {
        default: 'gap-3 p-3.5',
        sm: 'gap-2.5 px-3 py-2.5',
      },
    },
    defaultVariants: {
      variant: 'outline',
      size: 'default',
    },
  },
);

export interface ItemProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof itemVariants> {}

export function Item({ className, variant, size, ...props }: ItemProps) {
  return (
    <div
      data-slot="item"
      data-variant={variant ?? 'outline'}
      data-size={size ?? 'default'}
      className={cn(itemVariants({ variant, size }), className)}
      {...props}
    />
  );
}

const itemMediaVariants = cva('flex shrink-0 items-center justify-center', {
  variants: {
    variant: {
      default: 'bg-transparent text-muted-foreground',
      icon: 'h-7 w-7 rounded-md border border-border bg-surface text-muted-foreground [&_svg]:size-3.5',
      image: 'h-9 w-9 overflow-hidden rounded-md border border-border',
    },
  },
  defaultVariants: {
    variant: 'icon',
  },
});

export interface ItemMediaProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof itemMediaVariants> {}

export function ItemMedia({ className, variant, ...props }: ItemMediaProps) {
  return (
    <div
      data-slot="item-media"
      data-variant={variant ?? 'icon'}
      className={cn(itemMediaVariants({ variant }), className)}
      {...props}
    />
  );
}

export function ItemContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="item-content"
      className={cn('flex min-w-0 flex-1 flex-col gap-0.5', className)}
      {...props}
    />
  );
}

export function ItemTitle({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="item-title"
      className={cn('flex w-fit items-center gap-1.5 text-xs font-medium text-foreground leading-snug', className)}
      {...props}
    />
  );
}

export function ItemDescription({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <p
      data-slot="item-description"
      className={cn('text-[11px] text-muted-foreground leading-relaxed line-clamp-2', className)}
      {...props}
    />
  );
}

export function ItemActions({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="item-actions"
      className={cn('flex shrink-0 items-center gap-1.5', className)}
      {...props}
    />
  );
}
