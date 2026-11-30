/**
 * Drops repeats of the same incident within a window. Alerting systems
 * re-fire; without this every notification would open a ticket. Backed by
 * Cloudflare KV with a TTL, so it survives restarts and works across the
 * edge (KV is eventually consistent; a rare double ticket is acceptable).
 */
export async function isDuplicate(kv: KVNamespace | undefined, key: string, minutes: number): Promise<boolean> {
  if (!kv) return false
  const k = `incident:${key}`
  if (await kv.get(k)) return true
  await kv.put(k, new Date().toISOString(), { expirationTtl: Math.max(60, minutes * 60) })
  return false
}
