// @vitest-environment jsdom
/**
 * Shared loading placeholders: bars stay decorative so loading labels remain
 * the only announced status text, and widths cycle when fewer are supplied.
 */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Skeleton, SkeletonRows } from '../src/client/Skeleton.tsx'

describe('Skeleton', () => {
  it('renders a decorative block', () => {
    const { container } = render(<Skeleton width={120} height={14} />)
    const bar = container.firstElementChild as HTMLElement
    expect(bar.getAttribute('aria-hidden')).toBe('true')
    expect(bar.style.width).toBe('120px')
    expect(bar.style.height).toBe('14px')
  })

  it('renders the requested number of decorative rows and cycles widths', () => {
    const { container } = render(<SkeletonRows rows={3} widths={['80%', '60%']} />)
    const rows = container.querySelectorAll('[aria-hidden="true"] > [aria-hidden="true"]')
    expect(rows).toHaveLength(3)
    expect((rows[0] as HTMLElement).style.width).toBe('80%')
    expect((rows[1] as HTMLElement).style.width).toBe('60%')
    expect((rows[2] as HTMLElement).style.width).toBe('80%')
  })
})
