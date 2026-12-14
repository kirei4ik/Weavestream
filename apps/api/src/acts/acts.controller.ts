import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  createActSchema,
  updateActSchema,
  type CreateActInput,
  type UpdateActInput,
} from '@weavestream/shared';
import { CurrentUser, type AuthedUser } from '../common/current-user.decorator.js';
import { ZodBody } from '../common/zod-validation.pipe.js';
import { requestMetaOf as meta } from '../common/request-meta.js';
import { RequirePermission } from '../rbac/require-permission.decorator.js';
import { ActsService } from './acts.service.js';

@Controller({ path: 'companies/:companyId/acts', version: '1' })
export class ActsController {
  constructor(private readonly acts: ActsService) {}

  @Get()
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  async list(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
  ) {
    return { items: await this.acts.list(actor, companyId) };
  }

  @Get(':id')
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  async get(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.acts.get(actor, companyId, id);
  }

  @Post()
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  async create(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Body(new ZodBody(createActSchema)) dto: CreateActInput,
    @Req() req: Request,
  ) {
    return this.acts.create(actor, companyId, dto, meta(req));
  }

  @Patch(':id')
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  async update(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(updateActSchema)) dto: UpdateActInput,
    @Req() req: Request,
  ) {
    return this.acts.update(actor, companyId, id, dto, meta(req));
  }
}
