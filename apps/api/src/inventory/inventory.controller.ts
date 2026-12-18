import { Body, Controller, Get, Module, Param, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  inventoryId,
  startInventory,
  scanInventory,
  finishInventory,
  type InventoryScan,
} from '@weavestream/shared';
import { InteractiveOnly } from '../auth/interactive-only.decorator.js';
import { CurrentUser, type AuthedUser } from '../common/current-user.decorator.js';
import { requestMetaOf } from '../common/request-meta.js';
import { ZodBody, ZodParam } from '../common/zod-validation.pipe.js';
import { EquipmentRegistryClient } from '../equipment-registry/equipment-registry.client.js';
import { RequirePermission } from '../rbac/require-permission.decorator.js';
import { InventoryService } from './inventory.service.js';

@Controller({ path: 'companies/:companyId/inventory', version: '1' })
@InteractiveOnly()
export class InventoryController {
  constructor(private service: InventoryService) {}
  @Get()
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  home(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ZodParam(inventoryId)) companyId: string,
  ) {
    return this.service.home(actor, companyId);
  }
  @Get(':id')
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  get(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ZodParam(inventoryId)) companyId: string,
    @Param('id', new ZodParam(inventoryId)) id: string,
  ) {
    return this.service.get(actor, companyId, id);
  }
  @Post()
  @Throttle({ global: { limit: 10, ttl: 60000 } })
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  start(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ZodParam(inventoryId)) companyId: string,
    @Body(new ZodBody(startInventory)) body: { locationId: string },
    @Req() req: Request,
  ) {
    return this.service.start(actor, companyId, body.locationId, requestMetaOf(req));
  }
  @Post(':id/scan')
  @Throttle({ global: { limit: 30, ttl: 60000 } })
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  scan(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ZodParam(inventoryId)) companyId: string,
    @Param('id', new ZodParam(inventoryId)) id: string,
    @Body(new ZodBody(scanInventory)) body: InventoryScan,
    @Req() req: Request,
  ) {
    return this.service.scan(actor, companyId, id, body, requestMetaOf(req));
  }
  @Post(':id/finish')
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  finish(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ZodParam(inventoryId)) companyId: string,
    @Param('id', new ZodParam(inventoryId)) id: string,
    @Body(new ZodBody(finishInventory)) body: { version: number },
    @Req() req: Request,
  ) {
    return this.service.finish(actor, companyId, id, body.version, requestMetaOf(req));
  }
}

@Module({
  controllers: [InventoryController],
  providers: [
    InventoryService,
    { provide: EquipmentRegistryClient, useFactory: () => EquipmentRegistryClient.fromEnv() },
  ],
})
export class InventoryModule {}
