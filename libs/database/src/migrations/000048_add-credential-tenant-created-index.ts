import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddCredentialTenantCreatedIndex';

export class AddCredentialTenantCreatedIndex1796152524112 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX idx_credential_tenant_created_id
      ON credential (tenant_id, created_at DESC, id DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS idx_credential_tenant_created_id
    `);
  }
}
