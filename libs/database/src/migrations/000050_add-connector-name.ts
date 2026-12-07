import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddConnectorName';

export class AddConnectorName1796318684205 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE connector_credential
        ADD COLUMN name varchar(255);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE connector_credential
        DROP COLUMN IF EXISTS name;
    `);
  }
}
