import {
  ApiJwtAuth,
  AuthenticationRequiredException,
  InsufficientScopeException,
  JwtGuard,
  ScopeAuthorizationService,
  TenantGuard,
} from '@app/auth';
import type { AuthenticatedRequest } from '@app/auth/types/express';
import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { SkipAutoAudit } from '../audit-log/skip-auto-audit.decorator';
import { API_VERSION } from '../common/constants/api-version.constants';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { CredentialReadService } from './credential-read.service';
import {
  CredentialResponseDto,
  CredentialsPaginationDto,
  PaginatedCredentialsResponseDto,
} from './dto/credential-response.dto';
import { ListCredentialsQueryDto } from './dto/list-credentials-query.dto';

@Injectable()
export class CredentialReadScopeGuard implements CanActivate {
  public constructor(private readonly scopes: ScopeAuthorizationService) {}

  public canActivate(context: ExecutionContext): boolean {
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!auth) {
      throw new AuthenticationRequiredException(
        'invalid_token',
        'Authenticated request context is missing',
      );
    }
    if (
      this.scopes.isPlatformAdmin(auth.roles) ||
      this.scopes.hasRequiredScopes(auth.scopes, ['credentials:offer']) ||
      this.scopes.hasRequiredScopes(auth.scopes, ['credentials:revoke'])
    ) {
      return true;
    }
    throw new InsufficientScopeException(
      'Token requires either credentials:offer or credentials:revoke',
    );
  }
}

@SkipAutoAudit()
@ApiTags('Credentials')
@ApiJwtAuth()
@UseGuards(
  JwtGuard,
  CredentialReadScopeGuard,
  TenantGuard,
  TenantStatusGuard,
  TenantTierRateLimitGuard,
)
@ApiUnauthorizedResponse({ description: 'Authentication is required' })
@ApiForbiddenResponse({
  description:
    'Requires credentials:offer or credentials:revoke and access to the tenant',
})
@Controller({ path: 'tenants/:tenantId/credentials', version: API_VERSION })
export class CredentialReadController {
  public constructor(private readonly credentials: CredentialReadService) {}

  @Get()
  @ApiOperation({
    operationId: 'listCredentials',
    summary: 'List issued credentials',
  })
  @ApiOkResponse({ type: PaginatedCredentialsResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid query, cursor, or tenant ID' })
  public async list(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query() query: ListCredentialsQueryDto,
  ): Promise<PaginatedCredentialsResponseDto> {
    const page = await this.credentials.list(tenantId, query);
    const pagination = new CredentialsPaginationDto();
    pagination.nextCursor = page.pagination.next_cursor;
    pagination.hasMore = page.pagination.has_more;
    return {
      data: page.data.map((credential) =>
        CredentialResponseDto.fromEntity(credential),
      ),
      pagination,
    };
  }

  @Get(':credentialId')
  @ApiOperation({
    operationId: 'getCredential',
    summary: 'Get credential details',
  })
  @ApiOkResponse({ type: CredentialResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid tenant or credential ID' })
  @ApiNotFoundResponse({ description: 'Credential not found for this tenant' })
  public async get(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('credentialId', ParseUUIDPipe) credentialId: string,
  ): Promise<CredentialResponseDto> {
    return CredentialResponseDto.fromEntity(
      await this.credentials.get(tenantId, credentialId),
    );
  }
}
