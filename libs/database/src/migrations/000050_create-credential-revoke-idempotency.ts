import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'CreateCredentialRevokeIdempotency';

export class CreateCredentialRevokeIdempotency1795820001815 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE credential_revoke_idempotency (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
        idempotency_key UUID NOT NULL,
        request_hash CHAR(64) NOT NULL,
        response_status SMALLINT NOT NULL CHECK (response_status IN (200, 202)),
        response_body JSONB NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_credential_revoke_idempotency_tenant_key
      ON credential_revoke_idempotency (tenant_id, idempotency_key);
    `);
    await queryRunner.query(`
      CREATE INDEX idx_credential_revoke_idempotency_tenant_expires
      ON credential_revoke_idempotency (tenant_id, expires_at);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_credential_revoke_idempotency_tenant_expires;',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS uq_credential_revoke_idempotency_tenant_key;',
    );
    await queryRunner.query(
      'DROP TABLE IF EXISTS credential_revoke_idempotency;',
    );
  }
}
