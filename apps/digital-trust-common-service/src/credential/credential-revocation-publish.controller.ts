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
  ApiNotFoundResponse,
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

import { normalizePublishRevocationsFilter } from './credential-revocation-publish.pure';
import { CredentialRevocationPublishService } from './credential-revocation-publish.service';
import { PublishRevocationsRequestDto } from './dto/publish-revocations-request.dto';

/** Publishes pending revocation deltas, optionally for one issuance profile. */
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
export class CredentialRevocationPublishController {
  public constructor(
    private readonly revocationPublish: CredentialRevocationPublishService,
  ) {}

  @Post('publish-revocations')
  @ApiParam({ name: 'tenantId', format: 'uuid' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    schema: { type: 'string', format: 'uuid' },
    description:
      'UUIDv4 idempotency key. Same-key/same-body retries replay the original response for 24 hours.',
  })
  @ApiBody({ type: PublishRevocationsRequestDto, required: false })
  @ApiOkResponse({
    description: 'Revocation publishing completed synchronously',
    type: OperationResponseDto,
  })
  @ApiAcceptedResponse({
    description: 'Revocation publishing in progress (async)',
    type: OperationResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'issuance_profile_id or Idempotency-Key is invalid',
  })
  @ApiNotFoundResponse({
    description: 'Issuance profile not found for this tenant',
  })
  @ApiConflictResponse({
    description:
      'The Idempotency-Key was used with a different body or its response cannot be replayed',
  })
  public async publish(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: PublishRevocationsRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationResponseDto> {
    if (idempotencyKey !== undefined) {
      await new ParseUUIDPipe({ version: '4' }).transform(idempotencyKey, {
        type: 'custom',
        data: 'idempotency-key',
      });
    }

    const submission = await this.revocationPublish.publish(
      tenantId,
      normalizePublishRevocationsFilter(dto),
      idempotencyKey,
    );

    res.status(submission.statusCode);

    return submission.body;
  }
}
