/**
 * Lightweight per-profile "recently used connections" memory for the tools
 * panel. The sidecar asset record has a `last_used_at` column, but the UI does
 * not write it today; keep the order local so opening a connection from the
 * list makes it a one-click return target without touching the asset contract.
 */

/** localStorage key; versioned so a future format can start clean. */
export const RECENT_ASSETS_KEY = 'starhub.recentAssets.v1'

/** How many recent connections the quick row shows. */
export const RECENT_ASSETS_LIMIT = 4

/** Read the remembered asset ids, tolerating missing/corrupt storage. */
export function readRecentAssetIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_ASSETS_KEY)
    if (raw === null) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === 'string' && item !== '')
      .slice(0, RECENT_ASSETS_LIMIT)
  } catch {
    return []
  }
}

/**
 * Mark one asset as just used and return the new most-recent-first list.
 * Failing storage (private mode, quota) degrades to the in-memory value.
 * @param assetId - id of the asset that was opened.
 * @returns the updated recent ids.
 */
export function rememberRecentAssetId(assetId: string): string[] {
  const next = [assetId, ...readRecentAssetIds().filter(id => id !== assetId)].slice(0, RECENT_ASSETS_LIMIT)
  try {
    localStorage.setItem(RECENT_ASSETS_KEY, JSON.stringify(next))
  } catch {
    // Storage unavailable: the caller still receives the updated list.
  }
  return next
}
