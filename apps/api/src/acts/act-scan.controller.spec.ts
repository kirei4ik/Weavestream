import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CsrfGuard } from '../auth/guards/csrf.guard.js';
import { INTERACTIVE_ONLY_KEY } from '../auth/interactive-only.decorator.js';
import { SKIP_CSRF_KEY } from '../common/public.decorator.js';
import { REQUIRE_PERMISSION_KEY } from '../rbac/require-permission.decorator.js';
import { actScanAppendSchema } from '@weavestream/shared';
import { ActScanController } from './act-scan.controller.js';

/**
 * Route boundaries of the phone scan (ws-af2): interactive-only (API keys
 * and MCP are refused), company-scoped `asset.write` on every route, CSRF
 * never skipped, and a Zod body on the append.
 */
describe('act scan route boundaries', () => {
  it('is interactive-only, permission-gated and never skips CSRF', () => {
    expect(Reflect.getMetadata(INTERACTIVE_ONLY_KEY, ActScanController)).toBe(true);
    expect(Reflect.getMetadata(SKIP_CSRF_KEY, ActScanController)).toBeUndefined();

    for (const handler of [
      ActScanController.prototype.createSession,
      ActScanController.prototype.revokeSession,
      ActScanController.prototype.appendItem,
    ]) {
      expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, handler)).toEqual({
        action: 'asset.write',
        companyIdFrom: 'params.companyId',
      });
      expect(Reflect.getMetadata(SKIP_CSRF_KEY, handler)).toBeUndefined();
      // Every route is rate-limited under the per-user guard.
      expect(Reflect.getMetadata('THROTTLER:LIMITglobal', handler)).toBeGreaterThan(0);
      expect(Reflect.getMetadata('THROTTLER:TTLglobal', handler)).toBeGreaterThan(0);
    }
  });

  it('validates the append body with the shared Zod schema', () => {
    // The ZodBody pipe on the route runs this schema; prove the shape it
    // enforces: unknown keys and bad shapes never reach the service.
    expect(actScanAppendSchema.safeParse({ sessionId: 'nope', value: '' }).success).toBe(false);
    expect(
      actScanAppendSchema.safeParse({ sessionId: '6f141294-7d64-4b1d-9d2a-0f2f5c9a1111', value: 'IT-00042' }).success,
    ).toBe(true);
  });

  it('rejects a cookie append that has no CSRF token', () => {
    const guard = new CsrfGuard(
      new Reflector(),
      { match: () => false } as never,
      { values: { SESSION_COOKIE_NAME: 'ws_session' } } as never,
    );
    const context = {
      getHandler: () => ActScanController.prototype.appendItem,
      getClass: () => ActScanController,
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          headers: {},
          cookies: {},
          user: { id: '33333333-3333-4333-8333-333333333333' },
        }),
      }),
    } as unknown as ExecutionContext;
    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });
});
