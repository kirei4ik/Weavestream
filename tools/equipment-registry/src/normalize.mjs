// Canonical form of an equipment code ("IT-00042" today, older non-standard
// numbers included). The registry, the routing export and the web receiver
// must agree on this module's rules, so `apps/web/src/lib/equipment-registry-client.ts`
// mirrors it. Change both together.
//
// Rules: NFKC, trim, upper case, 1..64 characters, letters (any script, so
// legacy Cyrillic numbers survive without truncation), digits and the
// separators `._/-`. A code always starts with a letter or a digit, so no code
// can look like a path segment (".." / "." / "-").
const CODE_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,62}$/u;

/** Returns the normalized key, or null when the raw value is not a code. */
export function normalizeCode(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.normalize('NFKC').trim().toUpperCase();
  if (!CODE_PATTERN.test(value)) return null;
  return value;
}

/** The numbering scheme the QR labels use today (`IT-` + five digits). */
export function isStandardCode(normalized) {
  return /^IT-[0-9]{5}$/.test(normalized);
}
