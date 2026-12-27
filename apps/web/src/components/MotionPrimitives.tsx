import NumberFlow from "@number-flow/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

/**
 * Canonical easing curves & spring presets (aligned with CSS tokens in app.css).
 * Never use ease-in on UI entrances; keep routine transitions under 300ms.
 */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;
export const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const;
export const EASE_DRAWER = [0.32, 0.72, 0, 1] as const;

export const SPRING_PILL = {
  type: "spring" as const,
  duration: 0.34,
  bounce: 0.12,
};

export const TRANSITION_MODAL = {
  duration: 0.22,
  ease: EASE_OUT,
};

export const TRANSITION_MODAL_EXIT = {
  duration: 0.15,
  ease: EASE_OUT,
};

export const TRANSITION_DRAWER_IN = {
  duration: 0.34,
  ease: EASE_DRAWER,
};

export const TRANSITION_DRAWER_OUT = {
  duration: 0.22,
  ease: EASE_OUT,
};

export const TRANSITION_POPOVER = {
  duration: 0.16,
  ease: EASE_OUT,
};

export const TRANSITION_COLLAPSE = {
  duration: 0.2,
  ease: EASE_OUT,
};

export function AnimatedModal({
  open,
  onClose,
  ariaLabel,
  dismissLabel = "关闭弹窗",
  modalClassName = "modal",
  children,
}: {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  dismissLabel?: string;
  modalClassName?: string;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.18, ease: EASE_OUT } }}
          exit={{ opacity: 0, transition: { duration: 0.14, ease: EASE_OUT } }}
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label={dismissLabel}
            className="backdrop-dismiss"
            onClick={onClose}
          />
          <motion.dialog
            open
            className={modalClassName}
            aria-label={ariaLabel}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0, transition: TRANSITION_MODAL }}
            exit={
              reduced
                ? { opacity: 0, transition: TRANSITION_MODAL_EXIT }
                : { opacity: 0, scale: 0.97, y: 4, transition: TRANSITION_MODAL_EXIT }
            }
          >
            {children}
          </motion.dialog>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function AnimatedCollapse({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className={className}
          style={{ overflow: "hidden" }}
          initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
          animate={{
            height: "auto",
            opacity: 1,
            transition: TRANSITION_COLLAPSE,
          }}
          exit={
            reduced
              ? { opacity: 0, transition: { duration: 0.14, ease: EASE_OUT } }
              : { height: 0, opacity: 0, transition: { duration: 0.17, ease: EASE_OUT } }
          }
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function AnimatedPopover({
  open,
  className,
  origin = "top right",
  children,
}: {
  open: boolean;
  className: string;
  origin?: string;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className={className}
          style={{ transformOrigin: origin }}
          initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.95, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0, transition: TRANSITION_POPOVER }}
          exit={
            reduced
              ? { opacity: 0, transition: { duration: 0.12, ease: EASE_OUT } }
              : { opacity: 0, scale: 0.96, y: -2, transition: { duration: 0.12, ease: EASE_OUT } }
          }
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function AnimatedNumber({
  value,
  suffix,
  className,
}: {
  value: number;
  suffix?: string;
  className?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <NumberFlow
      value={value}
      suffix={suffix}
      className={className ? `num-tabular ${className}` : "num-tabular"}
      animated={!reduced}
      respectMotionPreference
      transformTiming={{ duration: 380, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }}
      spinTiming={{ duration: 380, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }}
      opacityTiming={{ duration: 200, easing: "ease-out" }}
    />
  );
}
