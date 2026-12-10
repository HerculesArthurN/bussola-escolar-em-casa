import { createHash } from 'node:crypto';

/**
 * Serializes any JSON-compatible value with object keys sorted recursively
 * so identical payloads produce identical SHA-256 digests across devices.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((entry) =>
      entry === undefined ? 'null' : canonicalizeJson(entry),
    );
    return `[${items.join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const prop = obj[key];
    if (prop === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalizeJson(prop)}`);
  }
  return `{${entries.join(',')}}`;
}

/**
 * Computes the 64-character lowercase SHA-256 hex digest of the canonical JSON.
 */
export function computePayloadHashHex(value: unknown): string {
  return createHash('sha256').update(canonicalizeJson(value), 'utf8').digest('hex');
}

/**
 * Deterministic short digest used for idempotency keys in projections and effects.
 */
export function computeIdempotencyKey(...parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('|'), 'utf8').digest('hex');
}
