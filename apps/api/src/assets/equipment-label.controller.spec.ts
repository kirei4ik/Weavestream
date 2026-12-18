import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CsrfGuard } from '../auth/guards/csrf.guard.js';
import { INTERACTIVE_ONLY_KEY } from '../auth/interactive-only.decorator.js';
import { SKIP_CSRF_KEY } from '../common/public.decorator.js';
import { REQUIRE_PERMISSION_KEY } from '../rbac/require-permission.decorator.js';
import { EquipmentLabelController } from './equipment-label.controller.js';

describe('equipment label route boundaries', () => {
  it('requires asset.write and stays closed to API keys', () => {
    expect(Reflect.getMetadata(INTERACTIVE_ONLY_KEY, EquipmentLabelController)).toBe(true);
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, EquipmentLabelController.prototype.update)).toEqual({
      action: 'asset.write',
      companyIdFrom: 'params.companyId',
    });
    expect(Reflect.getMetadata(SKIP_CSRF_KEY, EquipmentLabelController.prototype.update)).toBeUndefined();
    expect(Reflect.getMetadata(SKIP_CSRF_KEY, EquipmentLabelController)).toBeUndefined();
  });

  it('rejects a cookie mutation without a CSRF token', () => {
    const guard = new CsrfGuard(
      new Reflector(),
      { match: () => false } as never,
      { values: { SESSION_COOKIE_NAME: 'ws_session' } } as never,
    );
    const context = {
      getHandler: () => EquipmentLabelController.prototype.update,
      getClass: () => EquipmentLabelController,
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
