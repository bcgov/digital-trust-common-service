import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddCredentialStateTimestampsCheck';

/**
 * Earlier writers could leave these timestamps unset, so legacy rows are
 * backfilled from `updated_at`, the closest recorded time to the transition,
 * before the constraint is validated.
 *
 * Added NOT VALID then validated separately so the full-table scan runs under
 * SHARE UPDATE EXCLUSIVE rather than blocking reads and writes.
 */
export class AddCredentialStateTimestampsCheck1796416335422 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE credential
         SET issued_at = updated_at
       WHERE state IN ('issued', 'revoked') AND issued_at IS NULL
    `);
    await queryRunner.query(`
      UPDATE credential
         SET revoked_at = updated_at
       WHERE state = 'revoked' AND revoked_at IS NULL
    `);
    await queryRunner.query(`
      ALTER TABLE credential
      ADD CONSTRAINT chk_credential_state_timestamps CHECK (
        (state NOT IN ('issued', 'revoked') OR issued_at IS NOT NULL)
        AND (state <> 'revoked' OR revoked_at IS NOT NULL)
      ) NOT VALID
    `);
    await queryRunner.query(`
      ALTER TABLE credential
      VALIDATE CONSTRAINT chk_credential_state_timestamps
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credential
      DROP CONSTRAINT IF EXISTS chk_credential_state_timestamps
    `);
  }
}
