import {
  ApiJwtAuth,
  CurrentAuth,
  JwtGuard,
  PLATFORM_ADMIN_ROLE,
  RequireRoles,
  RequireScopes,
  ScopeGuard,
  TENANT_SUPERUSER_SCOPE,
} from '@app/auth';
import type { AuthContext } from '@app/auth';
import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { SkipAutoAudit } from '../audit-log/skip-auto-audit.decorator';
import { assertTenantAccess } from '../common/assert-tenant-access';
import { API_VERSION } from '../common/constants/api-version.constants';

import { CreateTenantDto } from './dto/create-tenant.dto';
import { ListTenantsQueryDto } from './dto/list-tenants-query.dto';
import {
  PaginatedTenantsResponseDto,
  TenantResponseDto,
  TenantsPaginationDto,
} from './dto/tenant-response.dto';
import { UpdateTenantConfigDto } from './dto/update-tenant-config.dto';
import { UpdateTenantStatusDto } from './dto/update-tenant-status.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { TenantOnboardingResponseDto } from './onboarding/dto/tenant-onboarding-response.dto';
import { TenantOnboardingService } from './onboarding/tenant-onboarding.service';
import { TenantStatusGuard } from './tenant-status.guard';
import { PaginatedTenants, TenantService } from './tenant.service';

/**
 * Tagged per route for the audience docs: tenant lifecycle routes are
 * platform-admin only, settings routes are the tenant's own, and reading or
 * updating a tenant serves both.
 */
@SkipAutoAudit()
@ApiJwtAuth()
@UseGuards(JwtGuard, ScopeGuard, TenantStatusGuard)
@Controller({ path: 'tenants', version: API_VERSION })
export class TenantController {
  public constructor(
    private readonly tenantService: TenantService,
    private readonly tenantOnboardingService: TenantOnboardingService,
  ) {}

  @Post()
  @RequireRoles(PLATFORM_ADMIN_ROLE)
  @ApiTags('Tenants')
  @ApiOperation({
    summary: 'Create a tenant',
    description:
      'Creates a tenant and links the given owner email as its initial owner. Requires platform-admin privileges; there is no self-service tenant creation path currently.',
  })
  @ApiCreatedResponse({
    description: 'Tenant created successfully',
    type: TenantResponseDto,
  })
  @ApiConflictResponse({ description: 'Tenant slug already exists' })
  @ApiForbiddenResponse({ description: 'Caller is not a platform admin' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiBody({
    description: 'Tenant creation request',
    type: CreateTenantDto,
    examples: {
      example1: {
        summary: 'Create a new tenant',
        value: {
          name: 'Acme Corporation',
          slug: 'acme-corp',
          description: 'A sample tenant organization',
          config: { theme: 'dark', timezone: 'UTC' },
          owner_email: 'owner@acme-corp.example',
        },
      },
    },
  })
  public async create(
    @Body() dto: CreateTenantDto,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<TenantResponseDto> {
    const tenant = await this.tenantService.create(dto, auth);
    return TenantResponseDto.fromEntity(tenant);
  }

  @Patch(':id')
  @RequireScopes(TENANT_SUPERUSER_SCOPE)
  @ApiTags('Tenants', 'Tenant Settings')
  @ApiOperation({
    summary: 'Update a tenant',
    description:
      'Updates a tenant record. Requires a valid JWT and the tenant superuser scope, and the caller must match the tenant being modified unless the caller is a platform admin.',
  })
  @ApiParam({
    name: 'id',
    description: 'Tenant identifier',
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Tenant updated successfully',
    type: TenantResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not allowed to access or modify the target tenant',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiBody({
    description: 'Tenant update request',
    type: UpdateTenantDto,
    examples: {
      example1: {
        summary: 'Update tenant description and config',
        value: {
          description: 'Updated description',
          config: { theme: 'light', timezone: 'EST' },
        },
      },
    },
  })
  public async update(
    @Body() dto: UpdateTenantDto,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<TenantResponseDto> {
    this.assertTenantAccess(auth, id);
    const tenant = await this.tenantService.update(id, dto, auth);
    return TenantResponseDto.fromEntity(tenant);
  }

  @Patch(':id/config')
  @RequireScopes(TENANT_SUPERUSER_SCOPE)
  @ApiTags('Tenant Settings')
  @ApiOperation({
    summary: 'Update tenant configuration',
    description:
      'Merges the given keys into the tenant configuration (credential formats, default connector, feature flags). Keys omitted from the request body are left unchanged; `rate_limits` and `operation_ttl` are not writable through this endpoint. Requires the tenant superuser scope, and the caller must match the tenant being modified unless the caller is a platform admin.',
  })
  @ApiParam({
    name: 'id',
    description: 'Tenant identifier',
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Tenant configuration updated successfully',
    type: TenantResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Tenant not found, or default_connector does not exist',
  })
  @ApiConflictResponse({
    description:
      'default_connector belongs to a different tenant or is not active',
  })
  @ApiForbiddenResponse({
    description: 'Caller is not allowed to access or modify the target tenant',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiBody({
    description: 'Tenant configuration update request',
    type: UpdateTenantConfigDto,
    examples: {
      example1: {
        summary: 'Set allowed credential formats and default connector',
        value: {
          allowed_formats: ['anoncreds', 'sd-jwt'],
          default_connector: '123e4567-e89b-12d3-a456-426614174000',
        },
      },
    },
  })
  public async updateConfig(
    @Body() dto: UpdateTenantConfigDto,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<TenantResponseDto> {
    this.assertTenantAccess(auth, id);
    const tenant = await this.tenantService.updateConfig(id, dto, auth);
    return TenantResponseDto.fromEntity(tenant);
  }

  @Patch(':id/status')
  @RequireRoles(PLATFORM_ADMIN_ROLE)
  @ApiTags('Tenants')
  @ApiOperation({
    summary: 'Update tenant status',
    description:
      'Suspends, deactivates, or reactivates a tenant. Requires platform-admin privileges.',
  })
  @ApiParam({
    name: 'id',
    description: 'Tenant identifier',
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Tenant status updated successfully',
    type: TenantResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiConflictResponse({
    description: 'The requested status transition is not allowed',
  })
  @ApiForbiddenResponse({ description: 'Caller is not a platform admin' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiBody({
    description: 'Tenant status update request',
    type: UpdateTenantStatusDto,
    examples: {
      example1: {
        summary: 'Suspend a tenant',
        value: { status: 'suspended' },
      },
    },
  })
  public async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTenantStatusDto,
  ): Promise<TenantResponseDto> {
    const tenant = await this.tenantService.updateStatus(id, dto.status);
    return TenantResponseDto.fromEntity(tenant);
  }

  @Get()
  @ApiTags('Tenants')
  @ApiOperation({
    summary: 'List accessible tenants',
    description:
      'Returns a paginated list of all tenants for platform-admins, or the current tenant for tenant-scoped users.',
  })
  @ApiOkResponse({
    description: 'Paginated tenant list',
    type: PaginatedTenantsResponseDto,
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async list(
    @Query() query: ListTenantsQueryDto,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<PaginatedTenantsResponseDto> {
    const empty: PaginatedTenantsResponseDto = {
      data: [],
      pagination: TenantsPaginationDto.from({
        next_cursor: null,
        has_more: false,
      }),
    };

    if (!auth) {
      return empty;
    }

    if (auth.roles.includes(PLATFORM_ADMIN_ROLE)) {
      const page = await this.tenantService.list({
        limit: query.limit,
        cursor: query.cursor,
      });
      return this.toPaginatedResponse(page);
    }

    if (!auth.tenantId) {
      return empty;
    }

    const tenant = await this.tenantService.findById(auth.tenantId);
    return tenant
      ? {
          data: [TenantResponseDto.fromEntity(tenant)],
          pagination: TenantsPaginationDto.from({
            next_cursor: null,
            has_more: false,
          }),
        }
      : empty;
  }

  @Get(':id')
  @ApiTags('Tenants', 'Tenant Settings')
  @ApiOperation({
    summary: 'Fetch a tenant by id',
    description:
      'Returns a single tenant if the caller is a platform admin or belongs to the same tenant.',
  })
  @ApiParam({
    name: 'id',
    description: 'Tenant identifier',
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Tenant found',
    type: TenantResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not allowed to access the target tenant',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async findById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<TenantResponseDto | null> {
    const tenant = await this.tenantService.findById(id);

    if (!tenant) {
      return null;
    }

    this.assertTenantAccess(auth, tenant.id);
    return TenantResponseDto.fromEntity(tenant);
  }

  @Get(':id/onboarding')
  @RequireScopes(TENANT_SUPERUSER_SCOPE)
  @ApiTags('Tenant Settings')
  @ApiOperation({ summary: 'Get tenant onboarding progress' })
  @ApiParam({ name: 'id', description: 'Tenant identifier', format: 'uuid' })
  @ApiOkResponse({
    description: 'Current tenant onboarding readiness',
    type: TenantOnboardingResponseDto,
  })
  @ApiBadRequestResponse({ description: 'Tenant identifier must be a UUID' })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not allowed to access the target tenant',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async getOnboardingStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<TenantOnboardingResponseDto> {
    this.assertTenantAccess(auth, id);
    await this.tenantService.findById(id);
    const readiness = await this.tenantOnboardingService.getReadiness(id);
    return TenantOnboardingResponseDto.fromReadiness(readiness);
  }

  @Get('slug/:slug')
  @ApiTags('Tenants')
  @ApiOperation({
    summary: 'Fetch a tenant by slug',
    description:
      'Returns a tenant by slug when the caller is a platform admin or belongs to that tenant.',
  })
  @ApiParam({
    name: 'slug',
    description: 'Tenant slug',
    example: 'acme-corp',
  })
  @ApiOkResponse({
    description: 'Tenant found by slug',
    type: TenantResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not allowed to access the target tenant',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async findBySlug(
    @Param('slug') slug: string,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<TenantResponseDto | null> {
    const tenant = await this.tenantService.findBySlug(slug);

    if (!tenant) {
      return null;
    }

    this.assertTenantAccess(auth, tenant.id);
    return TenantResponseDto.fromEntity(tenant);
  }

  @Delete(':id')
  @RequireRoles(PLATFORM_ADMIN_ROLE)
  @ApiTags('Tenants')
  @ApiOperation({
    summary: 'Delete a tenant',
    description: 'Soft deletes a tenant. Requires platform-admin privileges.',
  })
  @ApiParam({
    name: 'id',
    description: 'Tenant identifier',
    format: 'uuid',
  })
  @ApiOkResponse({ description: 'Tenant deleted successfully' })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiForbiddenResponse({ description: 'Caller is not a platform admin' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async delete(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.tenantService.delete(id);
  }

  @Post(':id/restore')
  @RequireRoles(PLATFORM_ADMIN_ROLE)
  @ApiTags('Tenants')
  @ApiOperation({
    summary: 'Restore a soft-deleted tenant',
    description:
      'Restores a previously soft-deleted tenant. Requires platform-admin privileges.',
  })
  @ApiParam({
    name: 'id',
    description: 'Tenant identifier',
    format: 'uuid',
  })
  @ApiOkResponse({ description: 'Tenant restored successfully' })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiForbiddenResponse({ description: 'Caller is not a platform admin' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async restore(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.tenantService.restore(id);
  }

  private assertTenantAccess(
    auth: AuthContext | undefined,
    tenantId: string,
  ): void {
    assertTenantAccess(auth, tenantId);
  }

  private toPaginatedResponse(
    page: PaginatedTenants,
  ): PaginatedTenantsResponseDto {
    return {
      data: page.data.map((tenant) => TenantResponseDto.fromEntity(tenant)),
      pagination: TenantsPaginationDto.from(page.pagination),
    };
  }
}
