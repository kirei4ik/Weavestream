import { readFileSync } from 'node:fs';
import path from 'node:path';

// Keep every server-rendered entry gate aligned with the API's configured
// session cookie, not just Home: Home can redirect into another layout.
const ENTRY_GATES = [
  'page.tsx',
  'admin/layout.tsx',
  'me/layout.tsx',
  'portal/[companySlug]/layout.tsx',
  'access-pending/page.tsx',
];

describe('configured session-cookie entry gates', () => {
  it.each(ENTRY_GATES)('%s does not hard-code the default cookie', (file) => {
    const source = readFileSync(path.join(__dirname, file), 'utf8');
    expect(source).toContain('cookieStore.get(SESSION_COOKIE_NAME)');
    expect(source).not.toMatch(/cookieStore\.get\(['"]ws_session['"]\)/);
    expect(source).toContain('await getMe()');
  });
});
