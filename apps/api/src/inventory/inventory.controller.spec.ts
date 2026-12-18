import { INTERACTIVE_ONLY_KEY } from '../auth/interactive-only.decorator.js';
import { SKIP_CSRF_KEY } from '../common/public.decorator.js';
import { REQUIRE_PERMISSION_KEY } from '../rbac/require-permission.decorator.js';
import { InventoryController } from './inventory.controller.js';

it('keeps all inventory handlers interactive and scoped to company write access', () => {
  expect(Reflect.getMetadata(INTERACTIVE_ONLY_KEY, InventoryController)).toBe(true);
  expect(Reflect.getMetadata(SKIP_CSRF_KEY, InventoryController)).toBeUndefined();
  for (const name of ['home', 'get', 'start', 'scan', 'finish'] as const) {
    const method = InventoryController.prototype[name];
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, method)).toEqual({
      action: 'asset.write',
      companyIdFrom: 'params.companyId',
    });
    expect(Reflect.getMetadata(SKIP_CSRF_KEY, method)).toBeUndefined();
  }
});
