import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddCredentialRevocationRequest';

export class AddCredentialRevocationRequest1796840527471 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credential
      ADD COLUMN revocation_requested_at timestamptz NULL
    `);
    await queryRunner.query(`
      ALTER TABLE credential
      ADD CONSTRAINT chk_credential_revocation_requested
      CHECK (revocation_requested_at IS NULL OR state IN ('issued', 'revoked'))
    `);
    await queryRunner.query(`
      CREATE INDEX idx_credential_tenant_revocation_pending
      ON credential (tenant_id)
      WHERE revocation_requested_at IS NOT NULL AND revoked_at IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM credential WHERE revocation_requested_at IS NOT NULL
        ) THEN
          RAISE EXCEPTION 'Cannot remove credential revocation requests without losing data';
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      DROP INDEX IF EXISTS idx_credential_tenant_revocation_pending
    `);
    await queryRunner.query(`
      ALTER TABLE credential
        DROP CONSTRAINT IF EXISTS chk_credential_revocation_requested,
        DROP COLUMN IF EXISTS revocation_requested_at
    `);
  }
}
