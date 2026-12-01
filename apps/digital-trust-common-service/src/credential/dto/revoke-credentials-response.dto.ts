import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose } from 'class-transformer';

export type RevokeCredentialResultStatus =
  'marked_for_revocation' | 'pending' | 'failed';

export interface RevokeCredentialErrorData {
  code: string;
  message: string;
}

export interface RevokeCredentialResultData {
  credential_id: string;
  status: RevokeCredentialResultStatus;
  operation_id?: string;
  error?: RevokeCredentialErrorData;
}

export interface RevokeCredentialsResponseData {
  results: RevokeCredentialResultData[];
}

export class RevokeCredentialErrorDto {
  @ApiProperty()
  @Expose()
  public code!: string;

  @ApiProperty()
  @Expose()
  public message!: string;

  public static from(
    data: RevokeCredentialErrorData,
  ): RevokeCredentialErrorDto {
    const dto = new RevokeCredentialErrorDto();
    dto.code = data.code;
    dto.message = data.message;
    return dto;
  }
}

export class RevokeCredentialResultDto {
  @ApiProperty({ name: 'credential_id', format: 'uuid' })
  @Expose({ name: 'credential_id' })
  public credentialId!: string;

  @ApiProperty({
    enum: ['marked_for_revocation', 'pending', 'failed'],
  })
  @Expose()
  public status!: RevokeCredentialResultStatus;

  @ApiPropertyOptional({
    name: 'operation_id',
    format: 'uuid',
    description: 'Tenant-scoped operation to poll for the final outcome.',
  })
  @Expose({ name: 'operation_id' })
  public operationId?: string;

  @ApiPropertyOptional({ type: RevokeCredentialErrorDto })
  @Expose()
  public error?: RevokeCredentialErrorDto;

  public static from(
    data: RevokeCredentialResultData,
  ): RevokeCredentialResultDto {
    const dto = new RevokeCredentialResultDto();
    dto.credentialId = data.credential_id;
    dto.status = data.status;
    if (data.operation_id !== undefined) {
      dto.operationId = data.operation_id;
    }
    if (data.error !== undefined) {
      dto.error = RevokeCredentialErrorDto.from(data.error);
    }
    return dto;
  }
}

export class RevokeCredentialsResponseDto {
  @ApiProperty({
    description: 'One result for each requested ID, in request order.',
    type: [RevokeCredentialResultDto],
  })
  @Expose()
  public results!: RevokeCredentialResultDto[];

  public static from(
    data: RevokeCredentialsResponseData,
  ): RevokeCredentialsResponseDto {
    const dto = new RevokeCredentialsResponseDto();
    dto.results = data.results.map((result) =>
      RevokeCredentialResultDto.from(result),
    );
    return dto;
  }
}
