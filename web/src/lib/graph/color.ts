/**
 * Color mixing helpers for graph focus dimming and ghost layer rendering.
 *
 * Pre-computes opaque hex colors by blending toward the active theme canvas
 * background (#111110 Warm Carbon Dark or #F6F5F1 Warm Editorial Paper Light),
 * keeping unrelated context hue-preserving instead of accumulating alpha noise.
 */

export const GRAPH_BG_DARK = '#111110'
export const GRAPH_BG_LIGHT = '#F6F5F1'
export const DIM_FALLBACK_SOURCE = '#78716c'

export interface Rgb {
  r: number
  g: number
  b: number
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

function channelToHex(value: number): string {
  return clampChannel(value).toString(16).padStart(2, '0')
}

export function parseHexColor(color: string): Rgb | null {
  const hex = color.trim().toLowerCase()

  const long = /^#([0-9a-f]{6})$/.exec(hex)
  if (long) {
    const channels = long[1]
    if (!channels) return null
    return {
      r: parseInt(channels.slice(0, 2), 16),
      g: parseInt(channels.slice(2, 4), 16),
      b: parseInt(channels.slice(4, 6), 16),
    }
  }

  const short = /^#([0-9a-f]{3})$/.exec(hex)
  if (short) {
    const channels = short[1]
    if (!channels) return null
    const r = channels[0]
    const g = channels[1]
    const b = channels[2]
    if (!r || !g || !b) return null
    return {
      r: parseInt(`${r}${r}`, 16),
      g: parseInt(`${g}${g}`, 16),
      b: parseInt(`${b}${b}`, 16),
    }
  }

  return null
}

function rgbToHex({ r, g, b }: Rgb): string {
  return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`
}

export function safeColor(original: unknown, fallback: string): string {
  if (typeof original === 'string' && parseHexColor(original)) return original
  return fallback
}

export function mixColor(original: string, background: string, weight: number): string {
  const w = Math.max(0, Math.min(1, weight))
  const from = parseHexColor(original)
  const to = parseHexColor(background)
  if (!from || !to) return original

  return rgbToHex({
    r: from.r * (1 - w) + to.r * w,
    g: from.g * (1 - w) + to.g * w,
    b: from.b * (1 - w) + to.b * w,
  })
}

export function dimColor(
  original: unknown,
  amount: number,
  backgroundHex: string = GRAPH_BG_DARK,
): string {
  const source = safeColor(original, DIM_FALLBACK_SOURCE)
  return mixColor(source, backgroundHex, amount)
}
