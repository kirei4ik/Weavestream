import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { actScanAppendSchema, type ActScanAppendInput } from '@weavestream/shared';
import { InteractiveOnly } from '../auth/interactive-only.decorator.js';
import { CurrentUser, type AuthedUser } from '../common/current-user.decorator.js';
import { requestMetaOf as meta } from '../common/request-meta.js';
import { ZodBody } from '../common/zod-validation.pipe.js';
import { RequirePermission } from '../rbac/require-permission.decorator.js';
import { ActScanService } from './act-scan.service.js';

/**
 * The phone half of a draft act (ws-af2). Every route is interactive-only
 * (API keys and MCP are refused) and re-checks `asset.write` for this
 * company; the scan session's id in the URL is a locator, never a
 * credential — the service additionally requires the session's creator
 * to be the signed-in user.
 */
@Controller({ path: 'companies/:companyId/acts', version: '1' })
@InteractiveOnly()
export class ActScanController {
  constructor(private readonly scan: ActScanService) {}

  /** Open a fresh session; a previous `active` one is revoked inside. */
  @Post(':actId/scan-sessions')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  @Throttle({ global: { limit: 10, ttl: 60_000 } })
  async createSession(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('actId', new ParseUUIDPipe()) actId: string,
    @Req() req: Request,
  ) {
    return this.scan.createSession(actor, companyId, actId, meta(req));
  }

  /** Close the session; a repeat is a no-op with no audit row. */
  @Post(':actId/scan-sessions/:sessionId/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  @Throttle({ global: { limit: 10, ttl: 60_000 } })
  async revokeSession(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('actId', new ParseUUIDPipe()) actId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Req() req: Request,
  ) {
    return this.scan.revokeSession(actor, companyId, actId, sessionId, meta(req));
  }

  /**
   * One scanned or typed value from the phone. Idempotent for repeats:
   * a duplicate line answers `duplicate` without writing anything.
   */
  @Post(':actId/scan-items')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('asset.write', { companyIdFrom: 'params.companyId' })
  @Throttle({ global: { limit: 30, ttl: 60_000 } })
  async appendItem(
    @CurrentUser() actor: AuthedUser,
    @Param('companyId', new ParseUUIDPipe()) companyId: string,
    @Param('actId', new ParseUUIDPipe()) actId: string,
    @Body(new ZodBody(actScanAppendSchema)) body: ActScanAppendInput,
    @Req() req: Request,
  ) {
    return this.scan.appendItem(actor, companyId, actId, body, meta(req));
  }
}
