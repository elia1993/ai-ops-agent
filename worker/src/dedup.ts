/**
 * Drops repeats of the same incident within a window. Alerting systems
 * re-fire; without this every notification would open a ticket. Backed by
 * Cloudflare KV with a TTL, so it survives restarts and works across the
 * edge (KV is eventually consistent; a rare double ticket is acceptable).
 */
// KV keys are limited to 512 bytes and incident ids come from the caller.
const kvKey = (key: string) => `incident:${encodeURIComponent(key).slice(0, 480)}`

export async function isDuplicate(kv: KVNamespace | undefined, key: string, minutes: number): Promise<boolean> {
  if (!kv) return false
  const k = kvKey(key)
  if (await kv.get(k)) return true
  await kv.put(k, new Date().toISOString(), { expirationTtl: Math.max(60, minutes * 60) })
  return false
}

/**
 * Forgets an incident whose investigation produced no ticket, so the next
 * notification is investigated instead of being dropped as a duplicate.
 */
export async function release(kv: KVNamespace | undefined, key: string): Promise<void> {
  await kv?.delete(kvKey(key))
}
