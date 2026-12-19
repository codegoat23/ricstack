import { toast } from '@/components/liquid-glass/glass-toast';

export interface NotifyOptions {
  description?: string;
  duration?: number;
  action?: {
    label: string;
    onAction: () => void | Promise<void>;
  };
}

export const notify = {
  success(title: string, description?: string, opts: Omit<NotifyOptions, 'description'> = {}) {
    return toast.success(title, {
      ...(description ? { description } : {}),
      duration: opts.duration ?? 3800,
      ...(opts.action ? { action: opts.action } : {}),
    });
  },
  error(title: string, description?: string, opts: Omit<NotifyOptions, 'description'> = {}) {
    return toast.error(title, {
      ...(description ? { description } : {}),
      duration: opts.duration ?? 5200,
      ...(opts.action ? { action: opts.action } : {}),
    });
  },
  warning(title: string, description?: string, opts: Omit<NotifyOptions, 'description'> = {}) {
    return toast.warning(title, {
      ...(description ? { description } : {}),
      duration: opts.duration ?? 5500,
      ...(opts.action ? { action: opts.action } : {}),
    });
  },
  info(title: string, description?: string, opts: Omit<NotifyOptions, 'description'> = {}) {
    return toast.info(title, {
      ...(description ? { description } : {}),
      duration: opts.duration ?? 3600,
      ...(opts.action ? { action: opts.action } : {}),
    });
  },
};
