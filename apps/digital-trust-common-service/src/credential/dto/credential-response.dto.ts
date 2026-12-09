import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';

import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import { Credential, CredentialState } from '../credential.entity';
import { CREDENTIAL_ISSUANCE_METADATA_KEY } from '../issuance-handler/credential-issuance-handler';

export class CredentialResponseDto {
  @ApiProperty({ format: 'uuid' })
  public id!: string;

  @Expose({ name: 'tenant_id' })
  @ApiProperty({ name: 'tenant_id', format: 'uuid' })
  public tenantId!: string;

  @Expose({ name: 'issuance_profile_id' })
  @ApiProperty({ name: 'issuance_profile_id', format: 'uuid', nullable: true })
  public issuanceProfileId!: string | null;

  @Expose({ name: 'connection_id' })
  @ApiProperty({ name: 'connection_id', format: 'uuid', nullable: true })
  public connectionId!: string | null;

  @Expose({ name: 'exchange_id' })
  @ApiProperty({ name: 'exchange_id', format: 'uuid', nullable: true })
  public exchangeId!: string | null;

  @Expose({ name: 'connector_id' })
  @ApiProperty({ name: 'connector_id', format: 'uuid' })
  public connectorId!: string;

  @Expose({ name: 'external_id' })
  @ApiProperty({ name: 'external_id', type: String, nullable: true })
  public externalId!: string | null;

  @ApiProperty({ enum: CredentialDefinitionFormat })
  public format!: CredentialDefinitionFormat;

  @ApiProperty({ enum: CredentialState })
  public state!: CredentialState;

  @Expose({ name: 'operation_id' })
  @ApiProperty({ name: 'operation_id', format: 'uuid' })
  public operationId!: string;

  @ApiProperty({
    type: 'object',
    nullable: true,
    additionalProperties: true,
    description:
      'Public credential metadata; internal issuance data is omitted',
  })
  public metadata!: Record<string, unknown> | null;

  @Expose({ name: 'issued_at' })
  @ApiProperty({ name: 'issued_at', type: Date, nullable: true })
  public issuedAt!: Date | null;

  @Expose({ name: 'revocation_requested_at' })
  @ApiProperty({
    name: 'revocation_requested_at',
    type: Date,
    nullable: true,
    description: 'When revocation was requested',
  })
  public revocationRequestedAt!: Date | null;

  @Expose({ name: 'revoked_at' })
  @ApiProperty({ name: 'revoked_at', type: Date, nullable: true })
  public revokedAt!: Date | null;

  @Expose({ name: 'created_at' })
  @ApiProperty({ name: 'created_at', type: Date })
  public createdAt!: Date;

  @Expose({ name: 'updated_at' })
  @ApiProperty({ name: 'updated_at', type: Date })
  public updatedAt!: Date;

  public static fromEntity(credential: Credential): CredentialResponseDto {
    const dto = new CredentialResponseDto();
    dto.id = credential.id;
    dto.tenantId = credential.tenantId;
    dto.issuanceProfileId = credential.issuanceProfileId ?? null;
    dto.connectionId = credential.connectionId ?? null;
    dto.exchangeId = credential.exchangeId ?? null;
    dto.connectorId = credential.connectorId;
    dto.externalId = credential.externalId ?? null;
    dto.format = credential.format;
    dto.state = credential.state;
    dto.operationId = credential.operationId;
    dto.metadata = credential.metadata ? { ...credential.metadata } : null;
    if (dto.metadata) {
      delete dto.metadata[CREDENTIAL_ISSUANCE_METADATA_KEY];
    }
    dto.issuedAt = credential.issuedAt ?? null;
    dto.revocationRequestedAt = credential.revocationRequestedAt ?? null;
    dto.revokedAt = credential.revokedAt ?? null;
    dto.createdAt = credential.createdAt;
    dto.updatedAt = credential.updatedAt;
    return dto;
  }
}

export class CredentialsPaginationDto {
  @Expose({ name: 'next_cursor' })
  @ApiProperty({ name: 'next_cursor', type: String, nullable: true })
  public nextCursor!: string | null;

  @Expose({ name: 'has_more' })
  @ApiProperty({ name: 'has_more' })
  public hasMore!: boolean;
}

export class PaginatedCredentialsResponseDto {
  @ApiProperty({ type: [CredentialResponseDto] })
  public data!: CredentialResponseDto[];

  @ApiProperty({ type: CredentialsPaginationDto })
  public pagination!: CredentialsPaginationDto;
}
