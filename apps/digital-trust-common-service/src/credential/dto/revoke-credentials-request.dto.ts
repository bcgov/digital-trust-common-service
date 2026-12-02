import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsUUID,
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
  @ArrayUnique((id: string) => id.toLowerCase())
  @IsUUID('4', { each: true })
  public ids!: string[];
}
