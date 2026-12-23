import { MigrationInterface, QueryRunner } from 'typeorm';

export const migrationName = 'CutOverCredentialDefinitionIdentities';

/**
 * Makes the issuer_id, schema_id and cred_def_id columns the only home for a
 * credential definition's ledger identity. They replace the legacy
 * external_id column and the IDs kept inside the registration JSON.
 */
export class CutOverCredentialDefinitionIdentities1797456127811 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Step 1: fill in any identity column that is still empty for AnonCreds
    // definitions, using the legacy registration JSON. Values already in the
    // columns are kept. Blank IDs are ignored, and schema and definition IDs
    // are only copied once that artifact has finished registering (the
    // definition ID must also match external_id).
    await queryRunner.query(`
      UPDATE credential_definition
      SET issuer_id = COALESCE(issuer_id, CASE
            WHEN jsonb_typeof(registration -> 'issuerId') = 'string'
              AND registration ->> 'issuerId' ~ '[^[:space:]]'
            THEN registration ->> 'issuerId'
          END),
          schema_id = COALESCE(schema_id, CASE
            WHEN registration #>> '{schema,state}' = 'finished'
              AND jsonb_typeof(registration #> '{schema,id}') = 'string'
              AND registration #>> '{schema,id}' ~ '[^[:space:]]'
            THEN registration #>> '{schema,id}'
          END),
          cred_def_id = COALESCE(cred_def_id, CASE
            WHEN registration #>> '{definition,state}' = 'finished'
              AND jsonb_typeof(registration #> '{definition,id}') = 'string'
              AND external_id = registration #>> '{definition,id}'
              AND external_id ~ '[^[:space:]]'
            THEN external_id
          END)
      WHERE format::text = 'anoncreds' AND registration IS NOT NULL
    `);
    // Step 2: safety check before anything is removed. Abort the migration
    // if any row would lose data or break the new rules, so an operator can
    // fix the data first.
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM credential_definition
          -- A non-AnonCreds definition has a cred_def_id.
          WHERE (format::text <> 'anoncreds' AND cred_def_id IS NOT NULL)
            -- A non-AnonCreds definition has a legacy external_id, which
            -- would be lost when the column is dropped.
            OR (format::text <> 'anoncreds' AND external_id IS NOT NULL)
            -- A ready definition is missing its issuer_id or schema_id (or
            -- its cred_def_id, for AnonCreds).
            OR (registration_state = 'ready' AND (
              NOT COALESCE(issuer_id ~ '[^[:space:]]', false) OR
              NOT COALESCE(schema_id ~ '[^[:space:]]', false) OR
              (format::text = 'anoncreds' AND NOT COALESCE(cred_def_id ~ '[^[:space:]]', false))
            ))
            OR (format::text = 'anoncreds' AND (
              -- A pending registration has no issuer_id.
              (registration_state = 'pending' AND NOT COALESCE(issuer_id ~ '[^[:space:]]', false))
              -- The legacy external_id was not carried over to cred_def_id.
              OR (external_id IS NOT NULL AND external_id IS DISTINCT FROM cred_def_id)
              -- The issuer in the registration JSON disagrees with issuer_id.
              OR (registration ? 'issuerId' AND registration ->> 'issuerId' IS DISTINCT FROM issuer_id)
              -- The schema finished registering, but schema_id is blank or
              -- disagrees with the registration JSON.
              OR (registration #>> '{schema,state}' = 'finished'
                AND (NOT COALESCE(schema_id ~ '[^[:space:]]', false)
                  OR registration #>> '{schema,id}' IS DISTINCT FROM schema_id))
              -- The definition finished registering, but cred_def_id is
              -- blank or disagrees with the registration JSON.
              OR (registration #>> '{definition,state}' = 'finished'
                AND (NOT COALESCE(cred_def_id ~ '[^[:space:]]', false)
                  OR registration #>> '{definition,id}' IS DISTINCT FROM cred_def_id))
            ))
        ) THEN
          RAISE EXCEPTION 'Credential definition identities require operator reconciliation before cutover';
        END IF;
        -- A tenant has two active definitions with the same cred_def_id,
        -- which the unique index created below would reject.
        IF EXISTS (
          SELECT 1 FROM credential_definition
          WHERE is_active = true AND cred_def_id IS NOT NULL
          GROUP BY tenant_id, cred_def_id HAVING count(*) > 1
        ) THEN
          RAISE EXCEPTION 'Duplicate active credential definition identities require operator reconciliation before cutover';
        END IF;
      END $$;
    `);
    // Step 3: remove the IDs that now live in columns from the registration
    // JSON. issuerId is always removed. schema.id and definition.id are
    // removed only once that artifact has finished; an unfinished artifact
    // keeps its provisional id.
    await queryRunner.query(`
      UPDATE credential_definition
      SET registration =
        CASE WHEN registration #>> '{definition,state}' = 'finished'
          THEN jsonb_set(
            CASE WHEN registration #>> '{schema,state}' = 'finished'
              THEN jsonb_set(registration - 'issuerId', '{schema}',
                (registration -> 'schema') - 'id')
              ELSE registration - 'issuerId' END,
            '{definition}', (registration -> 'definition') - 'id')
          WHEN registration #>> '{schema,state}' = 'finished'
          THEN jsonb_set(registration - 'issuerId', '{schema}',
            (registration -> 'schema') - 'id')
          ELSE registration - 'issuerId' END
      WHERE format::text = 'anoncreds' AND registration IS NOT NULL
    `);
    // Step 4: enforce the rules from now on. Only AnonCreds definitions may
    // have a cred_def_id, and a ready definition must have a non-blank
    // issuer_id and schema_id (plus cred_def_id for AnonCreds).
    await queryRunner.query(`
      ALTER TABLE credential_definition
        ADD CONSTRAINT chk_credential_definition_native_identity CHECK (
          (format::text = 'anoncreds' OR cred_def_id IS NULL)
          AND (registration_state <> 'ready' OR (
            COALESCE(issuer_id ~ '[^[:space:]]', false)
            AND COALESCE(schema_id ~ '[^[:space:]]', false)
            AND (format::text <> 'anoncreds'
              OR COALESCE(cred_def_id ~ '[^[:space:]]', false))
          ))
        )
    `);
    // Step 5: within a tenant, only one active definition may use a given
    // cred_def_id.
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_credential_definition_tenant_cred_def
        ON credential_definition (tenant_id, cred_def_id)
        WHERE is_active = true AND cred_def_id IS NOT NULL
    `);
    // Step 6: index definitions by schema and issuer.
    await queryRunner.query(`
      CREATE INDEX idx_credential_definition_schema_issuer
        ON credential_definition (schema_id, issuer_id)
    `);
    // Step 7: drop the legacy external_id column and its index. cred_def_id
    // replaces it.
    await queryRunner.query(`
      DROP INDEX IF EXISTS idx_credential_definition_external_id;
      ALTER TABLE credential_definition DROP COLUMN external_id
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Reverses the cutover: restores external_id and the IDs inside the
    // registration JSON from the identity columns, then removes the indexes
    // and constraint added by up().
    await queryRunner.query(`
      -- Bring back the legacy external_id column, filled from cred_def_id.
      ALTER TABLE credential_definition ADD COLUMN external_id text;
      UPDATE credential_definition SET external_id = cred_def_id
      WHERE format::text = 'anoncreds';
      -- Put the finished schema and definition IDs back into the
      -- registration JSON.
      UPDATE credential_definition
      SET registration =
        CASE WHEN registration #>> '{definition,state}' = 'finished' AND cred_def_id IS NOT NULL
          THEN jsonb_set(
            CASE WHEN registration #>> '{schema,state}' = 'finished' AND schema_id IS NOT NULL
              THEN jsonb_set(registration, '{schema,id}', to_jsonb(schema_id))
              ELSE registration END,
            '{definition,id}', to_jsonb(cred_def_id))
          WHEN registration #>> '{schema,state}' = 'finished' AND schema_id IS NOT NULL
          THEN jsonb_set(registration, '{schema,id}', to_jsonb(schema_id))
          ELSE registration END
      WHERE format::text = 'anoncreds' AND registration IS NOT NULL;
      -- Put the issuer ID back into the registration JSON.
      UPDATE credential_definition
      SET registration = jsonb_set(registration, '{issuerId}', to_jsonb(issuer_id))
      WHERE format::text = 'anoncreds' AND registration IS NOT NULL AND issuer_id IS NOT NULL;
      -- Restore the legacy index, then remove the cutover indexes and
      -- constraint.
      CREATE INDEX idx_credential_definition_external_id ON credential_definition (external_id);
      DROP INDEX IF EXISTS uq_credential_definition_tenant_cred_def;
      DROP INDEX IF EXISTS idx_credential_definition_schema_issuer;
      ALTER TABLE credential_definition DROP CONSTRAINT IF EXISTS chk_credential_definition_native_identity
    `);
  }
}
