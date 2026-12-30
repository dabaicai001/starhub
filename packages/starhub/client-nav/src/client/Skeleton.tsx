/**
 * Shared loading placeholders for the asset workbenches.
 *
 * A shimmering bar reads as "content is on its way" without the layout jump a
 * spinner causes. Blocks are decorative (`aria-hidden`); the caller keeps its
 * own `role="status"` text so screen readers and tests still get the message.
 * Motion is enabled only when the user has not asked for reduced motion.
 */
import clsx from 'clsx'
import css from './Skeleton.module.css'

export interface SkeletonProps {
  /** CSS width, or a number of pixels. */
  width?: number | string
  /** CSS height, or a number of pixels. */
  height?: number | string
  className?: string
}

/** One rounded shimmer block. */
export function Skeleton({ width = '100%', height = 12, className }: SkeletonProps) {
  return <span className={clsx(css.skeleton, className)} style={{ width, height }} aria-hidden="true" />
}

export interface SkeletonRowsProps {
  /** Number of bars in the stack. */
  rows?: number
  /** Bar widths; the list cycles when shorter than `rows`. */
  widths?: readonly string[]
  /** Height of each bar in pixels. */
  rowHeight?: number
  /** Vertical gap in pixels. */
  gap?: number
  className?: string
}

/** A stack of skeleton bars sized for a list, table, or editor body. */
export function SkeletonRows({ rows = 4, widths, rowHeight = 13, gap = 9, className }: SkeletonRowsProps) {
  const count = Math.max(0, Math.floor(rows))
  return (
    <div className={clsx(css.rows, className)} style={{ gap }} aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} height={rowHeight} width={barWidth(widths, index)} />
      ))}
    </div>
  )
}

function barWidth(widths: readonly string[] | undefined, index: number): string {
  if (widths !== undefined && widths.length > 0) return widths[index % widths.length] ?? '100%'
  return `${88 - (index % 3) * 12}%`
}
