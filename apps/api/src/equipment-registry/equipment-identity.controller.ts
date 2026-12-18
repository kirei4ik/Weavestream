import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  confirmEquipmentIdentitySchema,
  type ConfirmEquipmentIdentityInput,
} from '@weavestream/shared';
import { InteractiveOnly } from '../auth/interactive-only.decorator.js';
import { CurrentUser, type AuthedUser } from '../common/current-user.decorator.js';
import { ZodBody } from '../common/zod-validation.pipe.js';
import { RequirePermission } from '../rbac/require-permission.decorator.js';
import { EquipmentIdentityService } from './equipment-identity.service.js';

/**
 * Confirm the inventory number printed on a device. The registry token
 * stays in the API process. API keys and MCP are refused by
 * `@InteractiveOnly`; cookie mutations still pass the global CSRF guard.
 */
@Controller({ path: 'companies/:companyId/assets/:assetId/equipment-identity', version: '1' })
@InteractiveOnly()
export class EquipmentIdentityController {
  constructor(private readonly identity: EquipmentIdentityService) {}

  @Get()
  @RequirePermission('asset.read', { companyIdFrom: 'params.companyId' })
  read(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('assetId', new ParseUUIDPipe()) assetId: string,
  ) {
    return this.identity.read(actor, companyId, assetId);
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  confirm(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('assetId', new ParseUUIDPipe()) assetId: string,
    @Body(new ZodBody(confirmEquipmentIdentitySchema)) body: ConfirmEquipmentIdentityInput,
  ) {
    return this.identity.confirm(actor, companyId, assetId, body);
  }
}
