import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import {
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { SkipAutoAudit } from '../../audit-log/skip-auto-audit.decorator';
import { API_VERSION } from '../../common/constants/api-version.constants';

import { ShortInvitationService } from './short-invitation.service';

@SkipAutoAudit()
@ApiTags('Connections')
@Controller({
  path: 'tenants/:tenantId/short-invitations',
  version: API_VERSION,
})
export class ShortInvitationController {
  public constructor(private readonly invitations: ShortInvitationService) {}

  @Get(':code')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Resolve a short invitation link',
    description:
      'Public bearer link returning the DIDComm invitation JSON. Expires after 24 hours and may be revoked earlier when the invitation is removed.',
  })
  @ApiOkResponse({
    description: 'The DIDComm out-of-band invitation JSON',
    schema: { type: 'object', additionalProperties: true },
  })
  @ApiNotFoundResponse({ description: 'Invitation not found' })
  @ApiGoneResponse({ description: 'Invitation expired' })
  public resolve(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('code') code: string,
  ): Promise<Record<string, unknown>> {
    return this.invitations.resolve(tenantId, code);
  }
}
