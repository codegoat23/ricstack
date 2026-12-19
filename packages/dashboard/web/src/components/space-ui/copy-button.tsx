import * as React from 'react';
import { Check, Copy } from '@/components/icons';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface CopyButtonProps {
  value: string;
  label?: string;
  className?: string;
}

export function CopyButton({ value, label, className }: CopyButtonProps) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API may be unavailable in non-secure contexts
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size={label ? 'xs' : 'icon'}
      onClick={handleCopy}
      title={copied ? 'Copied' : `Copy ${label ?? ''}`.trim()}
      className={cn('text-muted-foreground hover:text-foreground', className)}
    >
      <AnimatePresence mode="wait" initial={false}>
        {copied ? (
          <motion.span
            key="check"
            initial={{ scale: 0.6, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.6, opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="inline-flex items-center gap-1 text-emerald-500"
          >
            <Check className="h-3.5 w-3.5" />
            {label ? <span>Copied</span> : null}
          </motion.span>
        ) : (
          <motion.span
            key="copy"
            initial={{ scale: 0.6, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.6, opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="inline-flex items-center gap-1"
          >
            <Copy className="h-3.5 w-3.5" />
            {label ? <span>{label}</span> : null}
          </motion.span>
        )}
      </AnimatePresence>
    </Button>
  );
}
