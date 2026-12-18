/**
 * Where a page may send the user after login and MFA. The web login and MFA
 * pages and the API's single sign-on callback share this one rule, so the
 * two can never disagree about what is safe. Only two kinds of page need a
 * return path, so only they are allowed, each as an exact, same-origin path:
 * the remote MCP consent page with an interaction id, and the "Open in
 * Weavestream" links a Halo screen holds, with a numeric id. Anything else —
 * absolute URLs, `//host`, backslashes, `..`, encoded characters, query
 * strings — is ignored, so `?next=` can never become an open redirect.
 */
export const CONSENT_UID = /^[A-Za-z0-9_-]{16,64}$/;

const CONSENT_PATH = /^\/oauth\/consent\/([A-Za-z0-9_-]{16,64})$/;
const HALO_GO_PATH = /^\/admin\/go\/halo\/(client|user)\/[0-9]{1,12}$/;

/**
 * A permanent equipment address (`/go/equipment/IT-00042`). Scanning a sticker
 * while signed out sends the user here, so login and MFA must carry the exact
 * path back. The segment is the same shape the registry accepts — letters of
 * any script, digits and `._-` — and nothing else: no `%`, `/`, `?`, `#`, `..`
 * or query string can survive, so it cannot become an open redirect.
 */
const EQUIPMENT_GO_PATH = /^\/go\/equipment\/[\p{L}\p{N}][\p{L}\p{N}._-]{0,62}$/u;

/**
 * The phone half of a draft-act scan session (ws-af2):
 * `/admin/companies/{companyId}/acts/{actId}/scan/{sessionId}`. The session
 * id is an opaque row locator, not a credential — every endpoint still
 * checks the signed-in user — so carrying the exact path through login and
 * MFA grants nothing on its own. Same rules as the other entries: an exact,
 * same-origin path with no query string, so `?next=` can never become an
 * open redirect.
 */
const ACT_SCAN_PATH =
  /^\/admin\/companies\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/acts\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/scan\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return CONSENT_PATH.test(raw) || HALO_GO_PATH.test(raw) || EQUIPMENT_GO_PATH.test(raw) || ACT_SCAN_PATH.test(raw)
    ? raw
    : null;
}

/** `?next=…` for a validated path, or nothing. */
export function nextQuery(next: string | null | undefined): string {
  const safe = safeNextPath(next);
  return safe ? `?next=${encodeURIComponent(safe)}` : '';
}

/**
 * True for an "Open in Weavestream" Halo link. A Halo link is a route
 * handler, not a page, so leaving login or MFA for it needs a document
 * request rather than a client navigation (see `leaveAuthPage` in the
 * browser barrel). Lives here so the one allow-list regex stays in one place.
 */
export function isHaloGoPath(path: string): boolean {
  return HALO_GO_PATH.test(path);
}

/** True for a permanent equipment address, which is also a route handler. */
export function isEquipmentGoPath(path: string): boolean {
  return EQUIPMENT_GO_PATH.test(path);
}

/**
 * True for return paths that are route handlers rather than pages: they must
 * be entered with a document request, not a client navigation.
 */
export function isDocumentNavigationPath(path: string): boolean {
  return HALO_GO_PATH.test(path) || EQUIPMENT_GO_PATH.test(path);
}
