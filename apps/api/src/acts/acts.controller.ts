import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  actEquipmentQuerySchema,
  createActSchema,
  updateActSchema,
  type ActEquipmentQuery,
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

  @Get('equipment')
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  async equipment(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Query() query: Record<string, string | string[] | undefined>,
  ) {
    return this.acts.searchEquipment(actor, companyId, equipmentQuery(query));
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

  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  async post(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: Request,
  ) {
    return this.acts.post(actor, companyId, id, meta(req));
  }
}

function one(query: Record<string, string | string[] | undefined>, key: string): string | undefined {
  const value = query[key];
  return typeof value === 'string' ? value : undefined;
}

function equipmentQuery(query: Record<string, string | string[] | undefined>): ActEquipmentQuery {
  const raw: { q?: string; type?: string; senderId?: string; limit?: number; cursor?: string } = {};
  const q = one(query, 'q');
  const type = one(query, 'type');
  const senderId = one(query, 'senderId');
  const limit = one(query, 'limit');
  const cursor = one(query, 'cursor');
  if (q !== undefined && q !== '') raw.q = q;
  if (type !== undefined && type !== '') raw.type = type;
  if (senderId !== undefined && senderId !== '') raw.senderId = senderId;
  if (limit !== undefined && limit !== '') raw.limit = Number(limit);
  if (cursor !== undefined && cursor !== '') raw.cursor = cursor;
  const parsed = actEquipmentQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues[0]?.message ?? 'The equipment search is not valid.');
  }
  return parsed.data;
}
