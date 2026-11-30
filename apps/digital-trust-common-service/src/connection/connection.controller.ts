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
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiNotFoundResponse,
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
  public constructor(private readonly connectionService: ConnectionService) {}

  @Post()
  @ApiOkResponse({
    description: 'Invitation created or accepted (synchronous operation)',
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
      'Connection creation or acceptance request. Omit invitation_url to ' +
      'create a new invitation, or provide it to accept an existing one. ' +
      'Set connector_id to a tenant-owned connector UUID, or omit it/use ' +
      '"default" for the tenant default connector.',
    type: CreateConnectionDto,
    examples: {
      create: {
        summary: 'Create a new invitation',
        value: {
          protocol: 'didcomm-v2',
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
          protocol: 'didcomm-v2',
          connector_id: 'default',
          invitation_url: 'https://example.com/invitations/abc123',
        },
      },
      selectedConnector: {
        summary: 'Create an invitation using a specific connector',
        value: {
          protocol: 'didcomm-v2',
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
    description: 'Paginated list of connections for the specified tenant',
    type: PaginatedConnectionsResponseDto,
  })
  @ApiQuery({
    name: 'state',
    required: false,
    description: 'Filter connections by state',
  })
  @ApiQuery({
    name: 'protocol',
    required: false,
    description: 'Filter connections by protocol',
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
    const page =
      query.state || query.protocol
        ? await this.connectionService.findByTenantIdAndFilters(
            tenantId,
            query.state,
            query.protocol,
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
