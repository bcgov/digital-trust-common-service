import { ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import { CredentialState } from '../credential.entity';

export class ListCredentialsQueryDto {
  @ApiPropertyOptional({ enum: CredentialState })
  @IsOptional()
  @IsEnum(CredentialState)
  public state?: CredentialState;

  @Expose({ name: 'issuance_profile_id' })
  @ApiPropertyOptional({ name: 'issuance_profile_id', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  public issuanceProfileId?: string;

  @Expose({ name: 'connection_id' })
  @ApiPropertyOptional({ name: 'connection_id', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  public connectionId?: string;

  @ApiPropertyOptional({ enum: CredentialDefinitionFormat })
  @IsOptional()
  @IsEnum(CredentialDefinitionFormat)
  public format?: CredentialDefinitionFormat;

  @ApiPropertyOptional({ description: 'Opaque cursor from a previous page' })
  @IsOptional()
  @IsString()
  public cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  public limit?: number;
}
