import { ApiProperty } from '@nestjs/swagger';
import { Expose, Type } from 'class-transformer';
import {
  IsDefined,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { ConnectorType } from '../../connection/connection.entity';

export class ConnectorDto {
  @Expose({ name: 'api_key' })
  @ApiProperty({
    description: 'The API key used to authenticate with the agent endpoint',
    example: 'sk_live_abc123',
  })
  @IsString()
  @IsNotEmpty()
  public apiKey!: string;

  @Expose({ name: 'traction_tenant_id' })
  @ApiProperty({
    description:
      'The Traction sub-tenant ID this credential maps to (Traction connectors only)',
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    required: false,
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  public tractionTenantId?: string;

  @Expose({ name: 'webhook_secret' })
  @ApiProperty({
    description:
      'Shared secret Traction is configured to send back on inbound webhook callbacks for this connector',
    example: 'whsec_abc123',
    required: false,
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  public webhookSecret?: string;
}

export class CreateConnectorCredentialDto {
  @Expose()
  @ApiProperty({
    description: 'A friendly name for the connector; null clears the name',
    type: String,
    required: false,
    nullable: true,
    minLength: 1,
    maxLength: 255,
    example: 'Primary issuer',
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  public name?: string | null;

  @Expose({ name: 'connector_type' })
  @ApiProperty({
    description: 'The connector type',
    enum: ConnectorType,
    example: ConnectorType.TRACTION,
  })
  @IsEnum(ConnectorType)
  public connectorType!: ConnectorType;

  @Expose({ name: 'endpoint_url' })
  @ApiProperty({
    description: 'The endpoint URL for the connector agent',
    example: 'https://traction.example.com/api',
  })
  @IsUrl()
  public endpointUrl!: string;

  @Expose()
  @ApiProperty({
    description:
      'The connector-specific credentials. Encrypted at rest and never returned after creation.',
    type: ConnectorDto,
  })
  @IsDefined()
  @ValidateNested()
  @Type(() => ConnectorDto)
  public credentials!: ConnectorDto;
}
