// One notice of the unread stack: the top one is moved sideways, those behind it wait with only their edge in sight.
import { useRef, type ReactNode, type Ref } from 'react';
import { motion, useIsPresent, useMotionValue, useTransform } from 'motion/react';
import { prefersReducedMotion, REDUCED_FADE, SURFACE_EASE, SURFACE_ENTER, SURFACE_LEAVE } from '../../app/motion';

/** To the left or to the right. */
export type Way = -1 | 1;

// Released beyond this distance in CSS px or this speed in CSS px a second, the card goes on in that direction.
const SWIPE_DISTANCE = 80;
const SWIPE_SPEED = 400;
// The tilt in degrees, reached when the card is this many CSS px from its place.
const TILT = 6;
const TILT_DISTANCE = 240;
// In widths of the card, so that its tilted corners leave the panel too.
const LEAVE_WIDTHS = 1.25;

/** The top card and the edges behind it. */
const poses = [
  { y: 0, scale: 1, opacity: 1 },
  { y: 8, scale: 0.95, opacity: 0.8 },
  { y: 16, scale: 0.9, opacity: 0.5 },
];
export const STACK_DEPTH = poses.length;

/** `way` is read when the card leaves. A card without one was pushed off the end of the stack. */
export function NoticeCard({ depth, way, moveAway, children, ref }: {
  depth: number; way: () => Way | undefined; moveAway: (way: Way) => void; children: ReactNode; ref?: Ref<HTMLElement>;
}) {
  const present = useIsPresent();
  const card = useRef<HTMLDivElement>(null);
  // Only the finger moves `x`. The way out moves the place around it, so a late release cannot call the card back.
  const x = useMotionValue(0);
  const tilt = useTransform(x, [-TILT_DISTANCE, TILT_DISTANCE], [-TILT, TILT]);
  const sideways = useRef(false);
  const reduced = prefersReducedMotion();

  const leave = () => {
    const to = way();
    if (reduced || !to) return { opacity: 0, transition: { duration: REDUCED_FADE } };
    return {
      x: to * card.current!.offsetWidth * LEAVE_WIDTHS, rotate: to * TILT - tilt.get(),
      transition: { duration: SURFACE_LEAVE, ease: SURFACE_EASE },
    };
  };

  return (
    <motion.article ref={ref} className="notice-place" data-depth={depth} inert={!present || depth > 0}
      style={{ zIndex: present ? STACK_DEPTH - depth : way() ? STACK_DEPTH + 1 : 0, originY: 1 }}
      variants={{ leave }} initial={{ ...poses[depth], opacity: 0 }} animate={poses[depth]} exit="leave"
      transition={reduced ? { duration: 0 } : { duration: SURFACE_ENTER, ease: SURFACE_EASE }}>
      <motion.div ref={card} className="notice-card" style={{ x, rotate: tilt, originY: 1 }}
        drag={depth === 0 && 'x'} dragDirectionLock dragSnapToOrigin
        dragConstraints={{ left: 0, right: 0 }} dragElastic={reduced ? 0 : 1}
        onPointerDownCapture={() => { sideways.current = false; }}
        onDirectionLock={(axis) => { sideways.current = axis === 'x'; }}
        onDragEnd={(event, { offset, velocity }) => {
          const swiped = sideways.current;
          // The click of this release came before this frame. Later ones, also of the keyboard, are presses.
          sideways.current = false;
          // The browser cancels the pointer when it takes the gesture over, as for scrolling.
          if (!swiped || event.type === 'pointercancel') return;
          const to = offset.x < 0 ? -1 : 1;
          if (offset.x * to < SWIPE_DISTANCE && velocity.x * to < SWIPE_SPEED) return;
          // It goes on from where it was released.
          x.stop();
          moveAway(to);
        }}
        // A mouse released over the link where the swipe began would press that link.
        onClickCapture={(event) => {
          if (!sideways.current) return;
          event.preventDefault();
          event.stopPropagation();
        }}>
        <div className="notice-scroll">{children}</div>
      </motion.div>
    </motion.article>
  );
}
