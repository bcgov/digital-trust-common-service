import {
  ApiJwtAuth,
  JwtGuard,
  RequireScopes,
  ScopeGuard,
  TenantGuard,
} from '@app/auth';
import {
  Body,
  Controller,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiOkResponse,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';

import { SkipAutoAudit } from '../audit-log/skip-auto-audit.decorator';
import { API_VERSION } from '../common/constants/api-version.constants';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { CredentialRevokeService } from './credential-revoke.service';
import { RevokeCredentialsRequestDto } from './dto/revoke-credentials-request.dto';
import { RevokeCredentialsResponseDto } from './dto/revoke-credentials-response.dto';

@SkipAutoAudit()
@ApiTags('Credentials')
@ApiJwtAuth()
@UseGuards(
  JwtGuard,
  ScopeGuard,
  TenantGuard,
  TenantStatusGuard,
  TenantTierRateLimitGuard,
)
@RequireScopes('credentials:revoke')
@ApiUnauthorizedResponse({ description: 'Authentication is required' })
@ApiForbiddenResponse({
  description: 'Token lacks credentials:revoke, or tenant claim does not match',
})
@Controller({ path: 'tenants/:tenantId/credentials', version: API_VERSION })
export class CredentialRevokeController {
  public constructor(
    private readonly credentialRevoke: CredentialRevokeService,
  ) {}

  @Post('revoke')
  @ApiParam({ name: 'tenantId', format: 'uuid' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    schema: { type: 'string', format: 'uuid' },
    description:
      'UUIDv4 idempotency key. Same-key/same-body retries replay the original response for 24 hours.',
  })
  @ApiBody({
    type: RevokeCredentialsRequestDto,
    examples: {
      mixedResults: {
        summary: 'Mark multiple credentials for revocation',
        value: {
          ids: [
            '11111111-1111-4111-8111-111111111111',
            '22222222-2222-4222-8222-222222222222',
          ],
        },
      },
    },
  })
  @ApiOkResponse({
    description:
      'All credential marking results are final; individual results may have failed',
    type: RevokeCredentialsResponseDto,
  })
  @ApiAcceptedResponse({
    description: 'At least one credential is pending marking for revocation',
    type: RevokeCredentialsResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'IDs must be distinct UUIDv4 values; the list must contain 1 to 500 IDs',
  })
  @ApiConflictResponse({
    description:
      'The Idempotency-Key was already used with a different request body',
  })
  public async revoke(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: RevokeCredentialsRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RevokeCredentialsResponseDto> {
    if (idempotencyKey !== undefined) {
      await new ParseUUIDPipe({ version: '4' }).transform(idempotencyKey, {
        type: 'custom',
        data: 'idempotency-key',
      });
    }

    const submission = await this.credentialRevoke.revoke(
      tenantId,
      dto.ids,
      idempotencyKey,
    );

    res.status(submission.statusCode);

    return RevokeCredentialsResponseDto.from(submission.body);
  }
}
