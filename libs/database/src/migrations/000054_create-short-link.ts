import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'CreateShortLink';

export class CreateShortLink1797374794725 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE short_link (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
        code text NOT NULL,
        target_url text NOT NULL,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_short_link_tenant_code UNIQUE (tenant_id, code)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX idx_short_link_expires_at ON short_link (expires_at, id)
    `);
    await queryRunner.query(`
      CREATE INDEX idx_short_link_revoked_at ON short_link (revoked_at, id)
      WHERE revoked_at IS NOT NULL
    `);
    await queryRunner.query(`
      ALTER TABLE connection
      ADD COLUMN invitation_short_link_id uuid
        REFERENCES short_link(id) ON DELETE SET NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_connection_tenant_invitation_short_link
      ON connection (tenant_id, invitation_short_link_id)
      WHERE invitation_short_link_id IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS uq_connection_tenant_invitation_short_link
    `);
    await queryRunner.query(`
      ALTER TABLE connection DROP COLUMN IF EXISTS invitation_short_link_id
    `);
    await queryRunner.query('DROP TABLE IF EXISTS short_link');
  }
}
