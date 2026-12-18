import {
  ApiJwtAuth,
  CONNECTIONS_MANAGE_SCOPE,
  CurrentAuth,
  JwtGuard,
  RequireScopes,
  ScopeGuard,
  TenantGuard,
  type AuthContext,
} from '@app/auth';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiOkResponse,
  ApiNotFoundResponse,
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { SkipAutoAudit } from '../audit-log/skip-auto-audit.decorator';
import { API_VERSION } from '../common/constants/api-version.constants';
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { ConnectionService } from './connection.service';
import {
  ConnectionResponseDto,
  ConnectionsPaginationDto,
  PaginatedConnectionsResponseDto,
} from './dto/connection-response.dto';
import { CreateConnectionDto } from './dto/create-connection.dto';
import { ListConnectionsQueryDto } from './dto/list-connections-query.dto';
import { ShortInvitationService } from './invitation/short-invitation.service';

@SkipAutoAudit()
@ApiTags('Connections')
@ApiJwtAuth()
@UseGuards(
  JwtGuard,
  ScopeGuard,
  TenantGuard,
  TenantStatusGuard,
  TenantTierRateLimitGuard,
)
@RequireScopes(CONNECTIONS_MANAGE_SCOPE)
@ApiUnauthorizedResponse({ description: 'Authentication is required' })
@ApiForbiddenResponse({
  description: 'Token lacks connections:manage, or tenant claim does not match',
})
@Controller({ path: 'tenants/:tenantId/connections', version: API_VERSION })
export class ConnectionController {
  public constructor(
    private readonly connectionService: ConnectionService,
    private readonly shortInvitations: ShortInvitationService,
  ) {}

  @Post()
  @ApiOkResponse({
    description:
      'Invitation created or accepted (synchronous operation). Creation results include invitation_url and, when shortening succeeds, short_invitation_url and short_invitation_expires_at.',
    type: OperationResponseDto,
  })
  @ApiConflictResponse({
    description:
      'Multiple active connectors are configured; set default_connector or select a connector explicitly',
  })
  @ApiBadRequestResponse({
    description:
      'Invalid request, or connector_id does not identify an active connector in this tenant (CONNECTOR_SELECTION_INVALID)',
  })
  @ApiBody({
    description:
      'Create or accept an DIDComm v1 connection. Omit invitation_url to ' +
      'create a new invitation, or provide it to accept an existing one. ' +
      'Set connector_id to a tenant-owned connector UUID, or omit it/use ' +
      '"default" for the tenant default connector.',
    type: CreateConnectionDto,
    examples: {
      create: {
        summary: 'Create a new invitation',
        value: {
          connector_id: 'default',
          metadata: {
            alias: 'acme-partner',
            label: 'Acme Corp',
            goalCode: 'aries.rel.build',
            multiUse: false,
          },
        },
      },
      accept: {
        summary: 'Accept an existing invitation',
        value: {
          connector_id: 'default',
          invitation_url: 'https://example.com/invitations/abc123',
        },
      },
      selectedConnector: {
        summary: 'Create an invitation using a specific connector',
        value: {
          connector_id: '123e4567-e89b-12d3-a456-426614174002',
        },
      },
    },
  })
  public async create(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: CreateConnectionDto,
    @CurrentAuth() auth: AuthContext,
  ): Promise<OperationResponseDto> {
    const operation = await this.connectionService.create(tenantId, dto, auth);

    return OperationResponseDto.fromEntity(operation);
  }

  @Get()
  @ApiOkResponse({
    description:
      'Paginated connections, newest first (created_at DESC, id DESC)',
    type: PaginatedConnectionsResponseDto,
  })
  @ApiQuery({
    name: 'state',
    required: false,
    description: 'Filter connections by state',
  })
  @ApiQuery({
    name: 'connector_id',
    required: false,
    description: 'Filter connections by connector UUID',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    description: 'Opaque pagination cursor from a previous response',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Maximum number of connections to return (default 20)',
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  public async findByTenantId(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query() query: ListConnectionsQueryDto,
  ): Promise<PaginatedConnectionsResponseDto> {
    const options = {
      limit: query.limit,
      cursor: query.cursor,
      connectorId: query.connectorId,
    };
    const page = query.state
      ? await this.connectionService.findByTenantIdAndFilters(
          tenantId,
          query.state,
          options,
        )
      : await this.connectionService.findByTenantId(tenantId, options);

    return {
      data: page.data.map((connection) =>
        ConnectionResponseDto.fromEntity(connection),
      ),
      pagination: ConnectionsPaginationDto.from(
        page.pagination.next_cursor,
        page.pagination.has_more,
      ),
    };
  }

  @Get(':id/qr')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('image/png')
  @ApiOkResponse({
    description: 'PNG QR code of the short invitation link',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiNotFoundResponse({
    description: 'Connection not found, or no short invitation available',
  })
  @ApiGoneResponse({ description: 'Short invitation expired or abandoned' })
  public async qrCode(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<StreamableFile> {
    const png = await this.shortInvitations.qrCode(tenantId, id);

    return new StreamableFile(png, { type: 'image/png' });
  }

  @Get(':id')
  @ApiOkResponse({
    description: 'Connection found',
    type: ConnectionResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Connection not found' })
  public async findById(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAuth() auth: AuthContext,
  ): Promise<ConnectionResponseDto> {
    const connection = await this.connectionService.findById(
      tenantId,
      id,
      auth,
    );

    return ConnectionResponseDto.fromEntity(connection);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOkResponse({ description: 'Connection deleted successfully' })
  @ApiNotFoundResponse({ description: 'Connection not found' })
  public async delete(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAuth() auth: AuthContext,
  ): Promise<void> {
    return await this.connectionService.delete(tenantId, id, auth);
  }
}
