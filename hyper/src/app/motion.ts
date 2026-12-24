// How the surfaces that lie over the client come and go (HYPER-37). Durations are seconds and the easing is a cubic
// bezier, as Motion takes them.

export const SURFACE_ENTER = 0.3;
export const SURFACE_LEAVE = 0.24;
/** The fade that replaces every movement when the device asks for reduced motion. */
export const REDUCED_FADE = 0.1;
/** Slows down towards the end. */
export const SURFACE_EASE = [0.22, 1, 0.36, 1] as const;

export const prefersReducedMotion = () =>
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/** The same timing for `Element.animate`. The last frame stays until the animation or its element is removed. */
export const surfaceTiming = (seconds: number): KeyframeAnimationOptions => ({
  duration: seconds * 1000, easing: `cubic-bezier(${SURFACE_EASE.join(', ')})`, fill: 'both',
});
