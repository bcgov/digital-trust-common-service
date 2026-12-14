import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'AddCredentialDefinitionIdentityColumns';

export class AddCredentialDefinitionIdentityColumns1797287408482 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credential_definition
        ADD COLUMN issuer_id text,
        ADD COLUMN schema_id text,
        ADD COLUMN cred_def_id text
    `);

    await queryRunner.query(`
      UPDATE credential_definition
      SET issuer_id = CASE
            WHEN jsonb_typeof(registration -> 'issuerId') = 'string'
              AND btrim(registration ->> 'issuerId') <> ''
            THEN registration ->> 'issuerId'
          END,
          schema_id = CASE
            WHEN registration #>> '{schema,state}' = 'finished'
              AND jsonb_typeof(registration #> '{schema,id}') = 'string'
              AND btrim(registration #>> '{schema,id}') <> ''
            THEN registration #>> '{schema,id}'
          END,
          cred_def_id = CASE
            WHEN registration #>> '{definition,state}' = 'finished'
              AND jsonb_typeof(registration #> '{definition,id}') = 'string'
              AND btrim(registration #>> '{definition,id}') <> ''
              AND external_id = registration #>> '{definition,id}'
            THEN external_id
          END
      WHERE format::text = 'anoncreds' AND registration IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credential_definition
        DROP COLUMN IF EXISTS issuer_id,
        DROP COLUMN IF EXISTS schema_id,
        DROP COLUMN IF EXISTS cred_def_id
    `);
  }
}
