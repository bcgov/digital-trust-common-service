import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class RevokeCredentialsRequestDto {
  @Expose({ name: 'ids' })
  @ApiProperty({
    name: 'ids',
    description:
      'Distinct credential record UUIDs. Unknown IDs and IDs belonging to another tenant are returned as indistinguishable per-item failures.',
    type: 'array',
    items: { type: 'string', format: 'uuid' },
    minItems: 1,
    maxItems: 500,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique((id: unknown) =>
    typeof id === 'string' ? id.toLowerCase() : id,
  )
  @IsUUID('4', { each: true })
  public ids!: string[];

  @Expose({ name: 'publish' })
  @ApiPropertyOptional({
    name: 'publish',
    description:
      'Request immediate publication after marking. Defaults to false; publication is not yet implemented and this option is currently ignored.',
    type: 'boolean',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsBoolean()
  public publish?: boolean;
}
