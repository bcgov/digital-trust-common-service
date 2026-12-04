import { ApiPropertyOptional } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { IsUUID, ValidateIf } from 'class-validator';

export class PublishRevocationsRequestDto {
  @Expose({ name: 'issuance_profile_id' })
  @ApiPropertyOptional({
    name: 'issuance_profile_id',
    format: 'uuid',
    description:
      'Publish only pending revocations for credentials issued under this profile. Omit to publish all pending revocations for the tenant.',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsUUID()
  public issuanceProfileId?: string;
}
