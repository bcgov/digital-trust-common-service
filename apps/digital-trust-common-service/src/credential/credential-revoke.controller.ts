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
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { CredentialRevokeService } from './credential-revoke.service';
import { RevokeCredentialsRequestDto } from './dto/revoke-credentials-request.dto';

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
    description: 'Settled batch operation',
    type: OperationResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'IDs must be distinct UUIDv4 values; the list must contain 1 to 500 IDs',
  })
  @ApiConflictResponse({
    description:
      'The Idempotency-Key was used with a different body or its response cannot be replayed',
  })
  public async revoke(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: RevokeCredentialsRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationResponseDto> {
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
      dto.publish,
    );

    res.status(submission.statusCode);

    return submission.body;
  }
}
