import {
  ApiJwtAuth,
  CurrentAuth,
  JwtGuard,
  RequireScopes,
  ScopeGuard,
  TenantGuard,
  USERS_MANAGE_SCOPE,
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
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { SkipAutoAudit } from '../audit-log/skip-auto-audit.decorator';
import { API_VERSION } from '../common/constants/api-version.constants';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { CurrentTenantUser } from './current-tenant-user.decorator';
import { InviteTenantUserDto } from './dto/invite-tenant-user.dto';
import { ListTenantUsersQueryDto } from './dto/list-tenant-users-query.dto';
import {
  PaginatedTenantUsersResponseDto,
  TenantUserResponseDto,
  TenantUsersPaginationDto,
} from './dto/tenant-user-response.dto';
import { UpdateTenantUserDto } from './dto/update-tenant-user.dto';
import { RequireTenantRoles } from './require-tenant-roles.decorator';
import { TenantMembershipGuard } from './tenant-membership.guard';
import { TenantUser, TenantUserRole } from './tenant-user.entity';
import { TenantUserService } from './tenant-user.service';

@SkipAutoAudit()
@ApiTags('Tenant Users')
@ApiJwtAuth()
@UseGuards(
  JwtGuard,
  ScopeGuard,
  TenantGuard,
  TenantStatusGuard,
  TenantMembershipGuard,
)
@RequireScopes(USERS_MANAGE_SCOPE)
@RequireTenantRoles(TenantUserRole.OWNER, TenantUserRole.ADMIN)
@Controller({ path: 'tenants/:tenantId/users', version: API_VERSION })
export class TenantUserController {
  public constructor(private readonly tenantUserService: TenantUserService) {}

  @Post()
  @ApiOperation({
    summary: 'Invite a user to the tenant',
    description:
      'Creates a pending tenant user record for the given email address. The user is linked to a real identity on first login. Only an owner may invite another owner.',
  })
  @ApiCreatedResponse({
    description: 'User invited',
    type: TenantUserResponseDto,
  })
  @ApiConflictResponse({
    description: 'A tenant user with this email already exists for this tenant',
  })
  @ApiForbiddenResponse({
    description:
      'Caller lacks the required scope, is not an owner/admin of this tenant, or is an admin inviting an owner',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiBody({
    description: 'Tenant user invite request',
    type: InviteTenantUserDto,
    examples: {
      example1: {
        summary: 'Invite a tenant user',
        value: {
          email: 'john.doe@example.com',
          role: 'admin',
        },
      },
    },
  })
  public async create(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: InviteTenantUserDto,
    @CurrentTenantUser() callerTenantUser?: TenantUser,
  ): Promise<TenantUserResponseDto> {
    const created = await this.tenantUserService.invite(
      tenantId,
      dto,
      callerTenantUser,
    );
    return TenantUserResponseDto.fromEntity(created);
  }

  @Get()
  @ApiOperation({ summary: 'List tenant members' })
  @ApiOkResponse({
    description: 'Paginated user list',
    type: PaginatedTenantUsersResponseDto,
  })
  @ApiForbiddenResponse({
    description:
      'Caller lacks the required scope, or is not an owner/admin of this tenant',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async list(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Query() query: ListTenantUsersQueryDto,
    @CurrentTenantUser() callerTenantUser?: TenantUser,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<{
    data: TenantUserResponseDto[];
    pagination: TenantUsersPaginationDto;
    self_actions_allowed: boolean;
  }> {
    const page = await this.tenantUserService.list(
      tenantId,
      {
        limit: query.limit,
        cursor: query.cursor,
        search: query.search,
      },
      callerTenantUser,
      auth?.tokenType === 'user' ? auth.sub : undefined,
    );

    return {
      data: page.data.map((tenantUser) =>
        TenantUserResponseDto.fromEntity(tenantUser),
      ),
      pagination: TenantUsersPaginationDto.from(page.pagination),
      self_actions_allowed: page.self_actions_allowed,
    };
  }

  @Patch(':userId')
  @ApiOperation({
    summary: 'Update user role',
    description:
      "Only an owner may grant the owner role or change an owner's row. An active administrator may change their own role when another active administrator remains. Demoting or disabling an active owner requires another active owner to remain.",
  })
  @ApiOkResponse({
    description: 'Tenant user updated successfully',
    type: TenantUserResponseDto,
  })
  @ApiNotFoundResponse({ description: 'Tenant user not found' })
  @ApiConflictResponse({
    description:
      "Cannot remove the tenant's last active administrator or owner, disable/demote its last active owner, or change the role of its last owner",
  })
  @ApiForbiddenResponse({
    description:
      'Caller lacks the required scope, is not an owner/admin of this tenant, or is an admin acting on an owner or granting the owner role',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiBody({
    description: 'Tenant user update request',
    type: UpdateTenantUserDto,
    examples: {
      example1: {
        summary: 'Update user role and status',
        value: {
          role: 'member',
          status: 'active',
        },
      },
      example2: {
        summary: 'Update user display name',
        value: {
          display_name: 'Jane Doe',
        },
      },
    },
  })
  public async update(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateTenantUserDto,
    @CurrentTenantUser() callerTenantUser?: TenantUser,
  ): Promise<TenantUserResponseDto> {
    const updated = await this.tenantUserService.update(
      tenantId,
      userId,
      dto,
      callerTenantUser,
    );
    return TenantUserResponseDto.fromEntity(updated);
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove user from tenant',
    description:
      'Only an owner may remove another owner. An active administrator may remove themselves when another active administrator remains. Removing an active owner requires another active owner to remain.',
  })
  @ApiNoContentResponse({ description: 'Tenant user deleted successfully' })
  @ApiNotFoundResponse({ description: 'Tenant user not found' })
  @ApiConflictResponse({
    description:
      "Cannot remove the tenant's last active administrator or active owner, or remove the tenant's last owner",
  })
  @ApiForbiddenResponse({
    description:
      'Caller lacks the required scope, is not an owner/admin of this tenant, or is an admin removing an owner',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  public async delete(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentTenantUser() callerTenantUser?: TenantUser,
  ): Promise<void> {
    return await this.tenantUserService.delete(
      tenantId,
      userId,
      callerTenantUser,
    );
  }
}
