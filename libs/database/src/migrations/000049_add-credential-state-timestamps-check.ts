import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddCredentialStateTimestampsCheck';

export class AddCredentialStateTimestampsCheck1796416335422 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credential
      ADD CONSTRAINT chk_credential_state_timestamps CHECK (
        (state NOT IN ('issued', 'revoked') OR issued_at IS NOT NULL)
        AND (state <> 'revoked' OR revoked_at IS NOT NULL)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credential
      DROP CONSTRAINT IF EXISTS chk_credential_state_timestamps
    `);
  }
}
