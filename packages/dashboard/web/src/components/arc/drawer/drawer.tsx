import * as React from 'react';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { X } from '@/components/icons';
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  type PanInfo,
  type Transition,
} from 'motion/react';
import { cn } from '@/lib/utils';
import styles from './drawer.module.css';

// Arc UI motion tokens (aligned with uiarc.dev/r/drawer.json)
const MOTION = {
  duration: {
    instant: 0.12,
    fast: 0.16,
    standard: 0.24,
  },
  ease: {
    standard: [0.32, 0.72, 0, 1] as const,
    enter: [0.22, 1, 0.36, 1] as const,
  },
  blur: {
    subtle: 2,
    soft: 4,
  },
  spring: {
    smooth: { type: 'spring' as const, visualDuration: 0.34, bounce: 0 },
    snappy: { type: 'spring' as const, visualDuration: 0.22, bounce: 0.06 },
  },
};

const fade: Transition = { duration: MOTION.duration.instant };
const shadowOut: Transition = { duration: MOTION.duration.standard, times: [0, 0.65, 1], ease: 'linear' };
const leave: Transition = {
  default: { duration: MOTION.duration.standard, ease: [...MOTION.ease.standard] },
  opacity: shadowOut,
};
const flingOut: Transition = {
  default: { ...MOTION.spring.smooth, visualDuration: MOTION.duration.standard },
  opacity: shadowOut,
};

/**
 * Preserves the last non-null item shown in a drawer while it slides out.
 */
export function useDrawerItem<T>(item: T | null | undefined): T | null | undefined {
  const [last, setLast] = React.useState(item);
  if (item != null && item !== last) setLast(item);
  return item ?? last;
}

interface DrawerContextValue {
  open: boolean;
  flung: boolean;
  setOpen: (open: boolean) => void;
  fling: () => void;
}

const DrawerContext = React.createContext<DrawerContextValue | null>(null);

export interface DrawerProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean;
  children: React.ReactNode;
}

export function Drawer({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  modal = true,
  children,
}: DrawerProps) {
  const [uncontrolled, setUncontrolled] = React.useState(defaultOpen);
  const [flung, setFlung] = React.useState(false);
  const open = openProp ?? uncontrolled;

  const setOpen = React.useCallback(
    (next: boolean) => {
      setFlung(false);
      if (openProp === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [openProp, onOpenChange],
  );

  const fling = React.useCallback(() => {
    setFlung(true);
    if (openProp === undefined) setUncontrolled(false);
    onOpenChange?.(false);
  }, [openProp, onOpenChange]);

  const value = React.useMemo(
    () => ({ open, flung, setOpen, fling }),
    [open, flung, setOpen, fling],
  );

  return (
    <DrawerContext.Provider value={value}>
      <BaseDialog.Root open={open} onOpenChange={setOpen} modal={modal}>
        {children}
      </BaseDialog.Root>
    </DrawerContext.Provider>
  );
}

export const DrawerTrigger = BaseDialog.Trigger;
export const DrawerClose = BaseDialog.Close;

function SwapText({ text }: { text: string }) {
  const reduced = useReducedMotion();
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={text}
        className={styles.swap}
        initial={
          reduced
            ? false
            : { opacity: 0, y: '0.3em', filter: `blur(${MOTION.blur.soft}px)` }
        }
        animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
        exit={
          reduced
            ? { opacity: 0, transition: { duration: 0 } }
            : {
                opacity: 0,
                y: '-0.3em',
                filter: `blur(${MOTION.blur.subtle}px)`,
                transition: { duration: MOTION.duration.fast, ease: [...MOTION.ease.standard] },
              }
        }
        transition={{ duration: MOTION.duration.standard, ease: [...MOTION.ease.enter] }}
      >
        {text}
      </motion.span>
    </AnimatePresence>
  );
}

export interface DrawerContentProps {
  title: string;
  description?: string;
  side?: 'left' | 'right' | 'top' | 'bottom';
  container?: HTMLElement | null;
  className?: string;
  children: React.ReactNode;
}

export function DrawerContent({
  title,
  description,
  side = 'right',
  container,
  className,
  children,
}: DrawerContentProps) {
  const drawer = React.useContext(DrawerContext);
  const reduced = useReducedMotion();
  const panelRef = React.useRef<HTMLDivElement>(null);
  const offset = useMotionValue<number | string>(0);
  const pan = React.useRef<number | null>(null);

  const axis = side === 'left' || side === 'right' ? 'x' : 'y';
  const sign = side === 'right' || side === 'bottom' ? 1 : -1;
  const offscreen = { [axis]: `${sign * 100}%` };
  const draggable = drawer !== null && !reduced;

  React.useEffect(() => {
    if (drawer?.open) {
      offset.set(0);
    }
  }, [drawer?.open, offset]);

  const panelSize = () =>
    (axis === 'x' ? panelRef.current?.offsetWidth : panelRef.current?.offsetHeight) ?? 480;

  function panStart(event: PointerEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (!draggable || target?.closest("button, a, input, select, textarea, [role='button']")) return;
    const value = offset.get();
    pan.current = typeof value === 'number' ? value : (parseFloat(value) / 100) * panelSize();
    offset.stop();
  }

  function panMove(_: PointerEvent, info: PanInfo) {
    if (pan.current === null) return;
    const toward = (pan.current + info.offset[axis]) * sign;
    // Track 1:1 toward the dismissing edge, rubber-band away from it.
    offset.set(sign * (toward >= 0 ? toward : -Math.sqrt(-toward)));
  }

  function panEnd(_: PointerEvent, info: PanInfo) {
    if (pan.current === null) return;
    pan.current = null;
    const toward = Number(offset.get()) * sign;
    if (toward > panelSize() / 3 || (toward > 0 && info.velocity[axis] * sign > 500)) {
      drawer?.fling();
    } else {
      animate(offset, 0, MOTION.spring.snappy);
    }
  }

  const inner = (
    <>
      <motion.div
        className={cn(styles.header, draggable && styles.handle)}
        onPanStart={panStart}
        onPan={panMove}
        onPanEnd={panEnd}
      >
        <div className="min-w-0 flex-1">
          <BaseDialog.Title className={styles.title}>
            <SwapText text={title} />
          </BaseDialog.Title>
          {description ? (
            <BaseDialog.Description className={styles.description}>
              <SwapText text={description} />
            </BaseDialog.Description>
          ) : null}
        </div>
        <BaseDialog.Close className={styles.close} aria-label="Close drawer">
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </BaseDialog.Close>
      </motion.div>
      <div className={styles.body}>{children}</div>
    </>
  );

  return (
    <AnimatePresence custom={drawer?.flung ?? false}>
      {drawer?.open && (
        <BaseDialog.Portal key="arc-drawer" keepMounted container={container ?? undefined}>
          <BaseDialog.Backdrop
            render={
              <motion.div
                className={styles.overlay}
                data-contained={container ? '' : undefined}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{
                  opacity: 0,
                  transition: reduced
                    ? fade
                    : { duration: MOTION.duration.fast, ease: [...MOTION.ease.standard] },
                }}
                transition={
                  reduced
                    ? fade
                    : { duration: MOTION.duration.standard, ease: [...MOTION.ease.enter] }
                }
              />
            }
          />
          <BaseDialog.Popup
            render={
              <motion.div
                ref={panelRef}
                className={cn(styles.content, className)}
                data-side={side}
                data-contained={container ? '' : undefined}
                style={{ [axis]: offset }}
                variants={{
                  exit: (flung: boolean) =>
                    reduced
                      ? { opacity: 0, transition: fade }
                      : { ...offscreen, opacity: [1, 1, 0], transition: flung ? flingOut : leave },
                }}
                initial={reduced ? { opacity: 0 } : { ...offscreen, opacity: 1 }}
                animate={reduced ? { opacity: 1 } : { [axis]: 0, opacity: 1 }}
                exit="exit"
                transition={reduced ? fade : MOTION.spring.smooth}
              />
            }
          >
            {inner}
          </BaseDialog.Popup>
        </BaseDialog.Portal>
      )}
    </AnimatePresence>
  );
}

export default Drawer;
