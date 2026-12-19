import * as React from 'react';
import { Check, MessageSquareWarning, ShieldQuestion, Terminal, X } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button, type ButtonProps } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { cn } from '@/lib/utils';

/* -------------------------------------------------------------------------- */
/* Composable shadcn/ui Base UI Confirmation primitives (AI Elements pattern) */
/* -------------------------------------------------------------------------- */

export type ToolApprovalState =
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-denied';

export interface ToolApproval {
  id: string;
  approved?: boolean;
  reason?: string;
}

interface ConfirmationContextValue {
  approval?: ToolApproval;
  state: ToolApprovalState;
}

const ConfirmationContext = React.createContext<ConfirmationContextValue | null>(null);

function useConfirmationContext() {
  const ctx = React.useContext(ConfirmationContext);
  if (!ctx) {
    throw new Error('Confirmation subcomponents must be used within ToolConfirmation');
  }
  return ctx;
}

export interface ToolConfirmationProps extends React.HTMLAttributes<HTMLDivElement> {
  approval?: ToolApproval;
  state: ToolApprovalState;
  icon?: React.ReactNode;
}

export function ToolConfirmation({
  approval,
  state,
  icon,
  className,
  children,
  ...props
}: ToolConfirmationProps) {
  if (!approval) return null;
  return (
    <ConfirmationContext.Provider value={{ approval, state }}>
      <Item variant="outline" size="sm" className={cn('w-full', className)} {...props}>
        <ItemMedia variant="icon">{icon ?? <Terminal className="h-3.5 w-3.5" />}</ItemMedia>
        {children}
      </Item>
    </ConfirmationContext.Provider>
  );
}

export function ConfirmationTitle({
  description,
  className,
  children,
}: {
  description?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <ItemContent className={className}>
      <ItemTitle>{children}</ItemTitle>
      {description ? <ItemDescription>{description}</ItemDescription> : null}
    </ItemContent>
  );
}

export function ConfirmationRequest({ children }: { children: React.ReactNode }) {
  const { state } = useConfirmationContext();
  if (state !== 'approval-requested') return null;
  return <>{children}</>;
}

export function ConfirmationAccepted({ children }: { children: React.ReactNode }) {
  const { approval, state } = useConfirmationContext();
  if (
    !approval?.approved ||
    (state !== 'approval-responded' && state !== 'output-available')
  ) {
    return null;
  }
  return <>{children}</>;
}

export function ConfirmationRejected({ children }: { children: React.ReactNode }) {
  const { approval, state } = useConfirmationContext();
  if (
    approval?.approved !== false ||
    (state !== 'approval-responded' && state !== 'output-denied')
  ) {
    return null;
  }
  return <>{children}</>;
}

export function ConfirmationActions({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const { state } = useConfirmationContext();
  if (state !== 'approval-requested') return null;
  return <ItemActions className={cn('ml-auto', className)} {...props} />;
}

export function ConfirmationAction({ size = 'sm', ...props }: ButtonProps) {
  return <Button type="button" size={size} {...props} />;
}

/* -------------------------------------------------------------------------- */
/* RicStack Checkpoint Confirmation (used on Workbench & ApprovalPage)        */
/* -------------------------------------------------------------------------- */

export interface ConfirmationProps {
  checkpoint: 'plan' | 'escalation' | 'delivery';
  title: string;
  description: string;
  busy?: boolean;
  onDecision: (decision: 'approve' | 'changes' | 'reject', comment: string) => Promise<void> | void;
  className?: string;
}

export function Confirmation({
  checkpoint,
  title,
  description,
  busy = false,
  onDecision,
  className,
}: ConfirmationProps) {
  const [comment, setComment] = React.useState('');

  const submit = async (decision: 'approve' | 'changes' | 'reject') => {
    await onDecision(decision, comment.trim());
    setComment('');
  };

  return (
    <Item
      variant="outline"
      size="sm"
      className={cn(
        'flex-col items-stretch gap-3 border-amber-500/40 bg-amber-500/[0.06] dark:bg-amber-500/[0.07]',
        className,
      )}
    >
      <div className="flex w-full items-start gap-3">
        <ItemMedia variant="icon" className="border-amber-500/35 bg-amber-500/15 text-amber-500">
          <ShieldQuestion className="h-4 w-4" weight="Filled" />
        </ItemMedia>
        <ItemContent>
          <div className="flex flex-wrap items-center gap-2">
            <ItemTitle>{title}</ItemTitle>
            <Badge variant="warning" className="uppercase font-mono text-[10px]">
              checkpoint:{checkpoint}
            </Badge>
          </div>
          <ItemDescription>{description}</ItemDescription>
        </ItemContent>
      </div>

      <Textarea
        rows={2}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder="Optional approval note, requested changes for the Builder, or rejection reason..."
        disabled={busy}
        className="bg-background/90"
      />

      <ItemActions className="w-full justify-end">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => submit('reject')}>
          <X className="h-3.5 w-3.5" />
          Deny
        </Button>
        <Button type="button" variant="warning" size="sm" disabled={busy} onClick={() => submit('changes')}>
          <MessageSquareWarning className="h-3.5 w-3.5" />
          Request Changes
        </Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => submit('approve')}>
          <Check className="h-3.5 w-3.5" />
          Approve
        </Button>
      </ItemActions>
    </Item>
  );
}
