import { z } from 'zod';
import { normalizeEquipmentCode } from './equipment-identity.js';

/**
 * Phone scan input for a draft act (ws-af2). One `value` carries whatever
 * the phone produced: a raw equipment code typed by hand, or the exact
 * text of a scanned QR sticker. The server — never the browser — decides
 * which of the accepted shapes it is, and nothing is ever fetched from it.
 *
 * Accepted shapes, in order:
 *   1. `IT-00042` — a raw registry code.
 *   2. `/go/equipment/IT-00042` — the same-origin receiver path, exact.
 *   3. `https://<configured public origin>/go/equipment/IT-00042` — the
 *      absolute form of that path, with the origin taken from
 *      `EQUIPMENT_ID_BASE_URL` (labels' base), never hardcoded.
 * Everything else — `/l/…`, foreign origins (including a different port),
 * userinfo, query strings, encoded path tricks, any other URL — is refused.
 * One encoded code segment is decoded exactly once, matching printed labels.
 */

/** A stored `value` is a UTF-8 byte limit, not `string.length`. */
export const ACT_SCAN_VALUE_MAX_BYTES = 2048;

/**
 * Same line cap as `actItemsSchema` (the create/update payload): a scan
 * must never push a draft past what the normal form can still save, so
 * the append path refuses new lines at the same number. A repeat of a
 * line already on a full act stays an idempotent no-op.
 */
export const ACT_SCAN_MAX_ITEMS = 200;

/** One decoded registry-code segment: no encoded delimiters or traversal. */
const GO_SEGMENT = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,62}$/u;
const RELATIVE_GO_PATH = /^\/go\/equipment\/([^/]+)$/;

function decodeCodeSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment);
    return GO_SEGMENT.test(decoded) ? normalizeEquipmentCode(decoded) : null;
  } catch {
    return null;
  }
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Extract the equipment code from a scan value, or `null` when the value
 * is none of the accepted shapes. `expectedOrigin` is the public origin
 * absolute URLs must match exactly (protocol + host + configured port,
 * no userinfo); `null` disables the absolute form entirely. No network is
 * touched: the result is only a code for the registry resolve.
 */
export function parseActScanValue(
  raw: string,
  expectedOrigin: string | null,
): string | null {
  const value = raw.trim();
  if (value === '') return null;
  if (value.startsWith('/')) {
    const relative = RELATIVE_GO_PATH.exec(value);
    if (!relative?.[1]) return null;
    return decodeCodeSegment(relative[1]);
  }
  if (/^https?:\/\//i.test(value)) {
    if (!expectedOrigin) return null;
    // A raw backslash is a path separator to WHATWG URLs — a classic
    // trick shape. Nothing here navigates the value, but the accepted
    // grammar stays exact: reject it rather than silently normalize it.
    if (value.includes('\\')) return null;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (url.username !== '' || url.password !== '') return null;
    if (url.search !== '' || url.hash !== '') return null;
    if (url.origin !== expectedOrigin.trim().replace(/\/+$/, '').toLowerCase()) return null;
    // Match the source path, not URL.pathname: WHATWG URL normalization
    // would otherwise accept `/other/../go/equipment/...` as the receiver.
    const pathStart = value.indexOf('/', value.indexOf('://') + 3);
    if (pathStart < 0) return null;
    const segment = RELATIVE_GO_PATH.exec(value.slice(pathStart));
    return segment?.[1] ? decodeCodeSegment(segment[1]) : null;
  }
  // Not a path and not a URL: a plain code, typed by hand.
  return normalizeEquipmentCode(value);
}

/** One phone append against an open scan session. */
export const actScanAppendSchema = z
  .object({
    sessionId: z.string().uuid(),
    value: z
      .string()
      .min(1)
      .refine((v) => utf8ByteLength(v) <= ACT_SCAN_VALUE_MAX_BYTES, {
        message: 'The scanned value is too long.',
      }),
  })
  .strict();

export type ActScanAppendInput = z.infer<typeof actScanAppendSchema>;

export const ACT_SCAN_APPEND_RESULTS = ['added', 'duplicate'] as const;
export type ActScanAppendResultKind = (typeof ACT_SCAN_APPEND_RESULTS)[number];

/** The phone's answer for one scan. No registry ids, no other company's data. */
export const actScanAppendResultSchema = z
  .object({
    result: z.enum(ACT_SCAN_APPEND_RESULTS),
    assetId: z.string().uuid(),
    assetName: z.string(),
    position: z.number().int().min(1),
    itemCount: z.number().int().min(1),
    actVersion: z.number().int().min(1),
  })
  .strict();

export type ActScanAppendResult = z.infer<typeof actScanAppendResultSchema>;

/** The desktop's answer to "start scanning": the id the QR carries. */
export const actScanSessionViewSchema = z
  .object({
    sessionId: z.string().uuid(),
    expiresAt: z.string(),
  })
  .strict();

export type ActScanSessionView = z.infer<typeof actScanSessionViewSchema>;
