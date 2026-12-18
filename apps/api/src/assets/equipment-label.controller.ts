import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  updateEquipmentLabelSchema,
  type UpdateEquipmentLabelInput,
} from '@weavestream/shared';
import { InteractiveOnly } from '../auth/interactive-only.decorator.js';
import { CurrentUser, type AuthedUser } from '../common/current-user.decorator.js';
import { requestMetaOf as meta } from '../common/request-meta.js';
import { ZodBody } from '../common/zod-validation.pipe.js';
import { RequirePermission } from '../rbac/require-permission.decorator.js';
import { EquipmentLabelService } from './equipment-label.service.js';

/**
 * Explicit label state commands: confirm printing, confirm applying, mark a
 * sticker for replacement. Opening the card or a label preview never calls
 * these; the server stamps the date and the signed-in user and writes one
 * audit row with the transition.
 */
@Controller({ path: 'companies/:companyId/assets/:assetId/label', version: '1' })
@InteractiveOnly()
export class EquipmentLabelController {
  constructor(private readonly labels: EquipmentLabelService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  update(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('assetId', new ParseUUIDPipe()) assetId: string,
    @Body(new ZodBody(updateEquipmentLabelSchema)) body: UpdateEquipmentLabelInput,
    @Req() req: Request,
  ) {
    return this.labels.update(actor, companyId, assetId, body, meta(req));
  }
}
