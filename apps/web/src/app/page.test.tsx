import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import Home from './page';
import AdminLayout from './admin/layout';
import { getMe } from '../lib/server-api/auth';
import { canAccessAdminShell, isOperator } from '../lib/roles';

let mockSessionCookieName = 'ws_ui_qa_session';

jest.mock('next/headers', () => ({ cookies: jest.fn() }));
jest.mock('next/navigation', () => ({
  redirect: jest.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
jest.mock('../lib/api-config', () => ({
  get SESSION_COOKIE_NAME() {
    return mockSessionCookieName;
  },
}));
jest.mock('../lib/server-api/auth', () => ({ getMe: jest.fn() }));
jest.mock('../lib/roles', () => ({
  canAccessAdminShell: jest.fn(),
  isOperator: jest.fn(),
  preferredMembership: jest.fn(),
}));

const cookieStore = { get: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  (getMe as jest.Mock).mockReset();
  mockSessionCookieName = 'ws_ui_qa_session';
  (cookies as jest.Mock).mockResolvedValue(cookieStore);
  (getMe as jest.Mock).mockResolvedValue({ id: 'qa-user', role: 'SUPER_ADMIN' });
  (canAccessAdminShell as jest.Mock).mockReturnValue(true);
  (isOperator as jest.Mock).mockReturnValue(true);
  cookieStore.get.mockImplementation((name: string) =>
    name === mockSessionCookieName ? { value: 'synthetic-cookie-presence' } : undefined,
  );
});

describe('Home to admin session-cookie gates', () => {
  it.each(['ws_ui_qa_session', 'ws_session'])('keeps the full landing-to-admin chain on %s', async (name) => {
    mockSessionCookieName = name;
    await expect(Home()).rejects.toThrow('redirect:/admin');
    const result = await AdminLayout({ children: 'QA content' });
    expect(result.props.children).toBe('QA content');
    expect(getMe).toHaveBeenCalledTimes(2);
    expect(redirect).not.toHaveBeenCalledWith('/login');
  });

  it('rejects a missing configured cookie at the admin boundary', async () => {
    cookieStore.get.mockReturnValue(undefined);
    await expect(AdminLayout({ children: 'QA content' })).rejects.toThrow('redirect:/login');
    expect(getMe).not.toHaveBeenCalled();
  });

  it('keeps the admin authentication and role checks after cookie detection', async () => {
    (getMe as jest.Mock).mockResolvedValueOnce(null);
    await expect(AdminLayout({ children: 'QA content' })).rejects.toThrow('redirect:/login');
    (isOperator as jest.Mock).mockReturnValue(false);
    await expect(AdminLayout({ children: 'QA content' })).rejects.toThrow('redirect:/');
  });
});

describe('Home configured session cookie', () => {
  it('uses the configured cookie and still authenticates through getMe', async () => {
    await expect(Home()).rejects.toThrow('redirect:/admin');
    expect(cookieStore.get).toHaveBeenCalledWith('ws_ui_qa_session');
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledWith('/admin');
  });

  it('does not accept the default cookie in place of a configured cookie', async () => {
    cookieStore.get.mockImplementation((name: string) =>
      name === 'ws_session' ? { value: 'synthetic-cookie-presence' } : undefined,
    );
    await expect(Home()).rejects.toThrow('redirect:/login');
    expect(getMe).not.toHaveBeenCalled();
  });

  it('keeps the normal default-cookie path working', async () => {
    mockSessionCookieName = 'ws_session';
    await expect(Home()).rejects.toThrow('redirect:/admin');
    expect(cookieStore.get).toHaveBeenCalledWith('ws_session');
    expect(getMe).toHaveBeenCalledTimes(1);
  });

  it('does not treat cookie presence as successful authentication', async () => {
    (getMe as jest.Mock).mockResolvedValue(null);
    await expect(Home()).rejects.toThrow('redirect:/login');
    expect(getMe).toHaveBeenCalledTimes(1);
  });
});
