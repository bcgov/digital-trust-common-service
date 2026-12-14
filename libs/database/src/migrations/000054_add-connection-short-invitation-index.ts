import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddConnectionShortInvitationIndex';

export class AddConnectionShortInvitationIndex1797376380000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX idx_connection_tenant_short_invitation
      ON connection (tenant_id, (metadata ->> 'shortInvitationCode'))
      WHERE metadata ->> 'shortInvitationCode' IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS idx_connection_tenant_short_invitation
    `);
  }
}
