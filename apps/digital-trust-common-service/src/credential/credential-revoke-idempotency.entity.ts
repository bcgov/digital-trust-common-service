import { HttpStatus } from '@nestjs/common';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

import type { OperationResponseDto } from '../operation/dto/operation-response.dto';

export type StoredRevokeOperation = Omit<
  OperationResponseDto,
  'createdAt' | 'updatedAt'
> & {
  createdAt: string;
  updatedAt: string;
};

export const CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX =
  'uq_credential_revoke_idempotency_tenant_key';

@Entity({ name: 'credential_revoke_idempotency' })
@Index(
  CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
  ['tenantId', 'idempotencyKey'],
  { unique: true },
)
@Index('idx_credential_revoke_idempotency_tenant_expires', [
  'tenantId',
  'expiresAt',
])
export class CredentialRevokeIdempotency {
  @PrimaryGeneratedColumn('uuid')
  public id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  public tenantId!: string;

  @Column({ name: 'idempotency_key', type: 'uuid' })
  public idempotencyKey!: string;

  @Column({ name: 'request_hash', type: 'char', length: 64 })
  public requestHash!: string;

  @Column({ name: 'response_status', type: 'smallint' })
  public responseStatus!: HttpStatus.OK | HttpStatus.ACCEPTED;

  @Column({ name: 'response_body', type: 'jsonb' })
  public responseBody!: StoredRevokeOperation;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  public expiresAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  public createdAt!: Date;
}
