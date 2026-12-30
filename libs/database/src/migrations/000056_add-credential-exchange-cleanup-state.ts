import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddCredentialExchangeCleanupState';

export class AddCredentialExchangeCleanupState1798062588657 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credential_exchange
        ADD COLUMN cleanup_state varchar(32),
        ADD CONSTRAINT chk_credential_exchange_cleanup_state
          CHECK (cleanup_state IN ('pending', 'completed', 'attention-required'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM credential_exchange WHERE cleanup_state IS NOT NULL
        ) THEN
          RAISE EXCEPTION 'Cannot remove credential exchange cleanup state without losing data';
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE credential_exchange
        DROP CONSTRAINT IF EXISTS chk_credential_exchange_cleanup_state,
        DROP COLUMN IF EXISTS cleanup_state
    `);
  }
}
