/**
 * Calibrated Motion Tokens & Accessibility Gates (Emil Kowalski / Apple HIG).
 *
 * Rules:
 * - Zero animation on keyboard-initiated or high-frequency toggles.
 * - Custom ease-out (0.23, 1, 0.32, 1) on UI surfaces; exit faster than enter.
 * - Strictly compositor-friendly properties (transform, opacity).
 */

export const motionTokens = {
  duration: {
    instant: 0,
    press: 0.11,
    fast: 0.14,
    popoverIn: 0.16,
    popoverOut: 0.11,
    normal: 0.2,
    modalIn: 0.22,
    modalOut: 0.15,
  },
  easing: {
    out: [0.23, 1, 0.32, 1] as const,
    inOut: [0.77, 0, 0.175, 1] as const,
    drawer: [0.32, 0.72, 0, 1] as const,
    linear: [0, 0, 1, 1] as const,
  },
  scale: {
    enter: 0.96,
    press: 0.97,
  },
} as const

export const motionConfig = {
  prefersReduced(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
  },

  shouldAnimate(): boolean {
    return !this.prefersReduced()
  },

  cssBezier(kind: keyof typeof motionTokens.easing = 'out'): string {
    const [a, b, c, d] = motionTokens.easing[kind]
    return `cubic-bezier(${a}, ${b}, ${c}, ${d})`
  },
}
