// One notice of the unread stack: the top one is moved sideways, those behind it wait with only their edge in sight.
import { useRef, type ReactNode, type Ref } from 'react';
import { animate, motion, useIsPresent, useMotionValue, useTransform } from 'motion/react';
import { prefersReducedMotion, REDUCED_FADE, SURFACE_EASE, SURFACE_ENTER, SURFACE_LEAVE } from '../../app/motion';

/** To the left or to the right. */
export type Way = -1 | 1;

// Released beyond this distance in CSS px or this speed in CSS px a second, the card goes on in that direction.
export const SWIPE_DISTANCE = 80;
export const SWIPE_SPEED = 400;
// The direction is settled once the finger is more than this many CSS px from where it began.
const LOCK_DISTANCE = 10;
const SPRING_BACK = { type: 'spring', stiffness: 200, damping: 40, restDelta: 1, restSpeed: 10 } as const;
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

/** The larger movement decides, as a sideways swipe is rarely level. Motion's own lock takes any 10 px down for scrolling. */
const direction = ({ x, y }: { x: number; y: number }) => {
  if (Math.max(Math.abs(x), Math.abs(y)) <= LOCK_DISTANCE) return null;
  return Math.abs(x) > Math.abs(y) ? 'x' : 'y';
};

/** `way` is read when the card leaves. A card without one was pushed off the end of the stack. */
export function NoticeCard({ depth, way, moveAway, children, ref }: {
  depth: number; way: () => Way | undefined; moveAway: (way: Way) => void; children: ReactNode; ref?: Ref<HTMLElement>;
}) {
  const present = useIsPresent();
  const card = useRef<HTMLDivElement>(null);
  // Only the finger moves `x`. The way out moves the place around it, so a late release cannot call the card back.
  const x = useMotionValue(0);
  const tilt = useTransform(x, [-TILT_DISTANCE, TILT_DISTANCE], [-TILT, TILT]);
  // Where the finger took the card, which can still be on its way back.
  const taken = useRef(0);
  const axis = useRef<'x' | 'y' | null>(null);
  // Where the pointer went down, while it is still pressed on the card.
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const settle = (offset: { x: number; y: number }) => { axis.current ??= direction(offset); };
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
        onPointerDownCapture={({ isPrimary, button, clientX, clientY }) => {
          axis.current = null;
          pressed.current = isPrimary && button === 0 ? { x: clientX, y: clientY } : null;
        }}
        // `onPan` comes a frame later than the movement, and a quick release is clicked before that frame.
        onPointerMoveCapture={({ isPrimary, clientX, clientY }) => {
          if (isPrimary && pressed.current) settle({ x: clientX - pressed.current.x, y: clientY - pressed.current.y });
        }}
        onPointerUpCapture={() => { pressed.current = null; }}
        onPointerLeave={() => { pressed.current = null; }}
        onPanStart={() => {
          x.stop();
          taken.current = x.get();
        }}
        onPan={(_event, { offset }) => {
          // Also beside the card, where a mouse is not seen above.
          settle(offset);
          if (axis.current === 'x' && !reduced) x.set(taken.current + offset.x);
        }}
        onPanEnd={(event, { offset, velocity }) => {
          const swiped = axis.current === 'x';
          // The click of this release came before this frame. Later ones, also of the keyboard, are presses.
          axis.current = null;
          const to = offset.x < 0 ? -1 : 1;
          const far = offset.x * to >= SWIPE_DISTANCE || velocity.x * to >= SWIPE_SPEED;
          // The browser cancels the pointer when it takes the gesture over, as for scrolling.
          // A card that goes on does so from where it was released.
          if (swiped && far && event.type !== 'pointercancel') moveAway(to);
          else animate(x, 0, { ...SPRING_BACK, velocity: swiped && !reduced ? velocity.x : 0 });
        }}
        // A mouse released over the link where the swipe began would press that link.
        onClickCapture={(event) => {
          if (axis.current !== 'x') return;
          event.preventDefault();
          event.stopPropagation();
        }}>
        <div className="notice-scroll">{children}</div>
      </motion.div>
    </motion.article>
  );
}
