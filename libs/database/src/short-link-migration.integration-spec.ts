import { randomUUID } from 'node:crypto';

import { DataSource, QueryRunner } from 'typeorm';

import { CreateShortLink1797374794725 } from './migrations/000054_create-short-link';
import { buildSslConfig } from './ssl.util';

describe('short-link migration (integration)', () => {
  const migration = new CreateShortLink1797374794725();
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const connectionId = randomUUID();
  let db: DataSource;
  let runner: QueryRunner;

  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      entities: [],
      ssl: buildSslConfig(
        process.env.DB_SSL,
        process.env.DB_SSL_REJECT_UNAUTHORIZED,
        process.env.DB_SSL_CA,
      ),
    }).initialize();
  });

  beforeEach(async () => {
    runner = db.createQueryRunner();
    await runner.startTransaction();
    const schema = `short_link_migration_${randomUUID().replaceAll('-', '')}`;
    await runner.query(`CREATE SCHEMA "${schema}"`);
    await runner.query(`SET LOCAL search_path TO "${schema}", public`);
    await runner.query(`
      CREATE TABLE tenant (id uuid PRIMARY KEY);
      CREATE TABLE connection (
        id uuid PRIMARY KEY,
        tenant_id uuid REFERENCES tenant(id) ON DELETE CASCADE,
        metadata jsonb NOT NULL DEFAULT '{}'
      )
    `);
    await runner.query('INSERT INTO tenant VALUES ($1), ($2)', [
      tenantId,
      otherTenantId,
    ]);
    await runner.query(
      `INSERT INTO connection (id, tenant_id, metadata)
       VALUES ($1, $2, '{"shortInvitationCode":"legacy-code"}')`,
      [connectionId, tenantId],
    );
    await migration.up(runner);
  });

  afterEach(async () => {
    await runner.rollbackTransaction();
    await runner.release();
  });

  afterAll(async () => db.destroy());

  it('does not migrate old links and reverses without removing connections', async () => {
    await runner.query('SET LOCAL enable_seqscan = off');
    for (const [condition, order, index] of [
      ['expires_at <= now()', 'expires_at, id', 'idx_short_link_expires_at'],
      ['revoked_at IS NOT NULL', 'revoked_at, id', 'idx_short_link_revoked_at'],
    ]) {
      const plan: unknown = await runner.query(
        `EXPLAIN (FORMAT JSON) SELECT id, tenant_id FROM short_link
         WHERE ${condition} ORDER BY ${order} LIMIT 500`,
      );
      expect(JSON.stringify(plan)).toContain(index);
    }
    expect(await runner.query('SELECT code FROM short_link')).toEqual([]);
    expect(
      await runner.query('SELECT invitation_short_link_id FROM connection'),
    ).toEqual([{ invitation_short_link_id: null }]);
    await migration.down(runner);
    expect(await runner.query('SELECT id FROM connection')).toEqual([
      { id: connectionId },
    ]);
    expect(
      await runner.query(
        "SELECT to_regclass(current_schema() || '.short_link') AS table_name",
      ),
    ).toEqual([{ table_name: null }]);
  });

  it('permits the same code across tenants but enforces uniqueness within a tenant', async () => {
    await runner.query(
      `INSERT INTO short_link (tenant_id, code, target_url, expires_at)
       VALUES ($1, 'code', 'https://example.test/a', now() + interval '1 day'),
              ($2, 'code', 'https://example.test/b', now() + interval '1 day')`,
      [tenantId, otherTenantId],
    );
    await expect(
      runner.query(
        `INSERT INTO short_link (tenant_id, code, target_url, expires_at)
       VALUES ($1, 'code', 'https://example.test/c', now() + interval '1 day')`,
        [tenantId],
      ),
    ).rejects.toThrow('uq_short_link_tenant_code');
  });

  it('clears the connection link on deletion and cascades tenant-owned links', async () => {
    expect(
      await runner.query(`
        SELECT pg_get_indexdef(indexrelid, 1, true) AS leading_column
        FROM pg_index
        WHERE indexrelid = 'uq_connection_tenant_invitation_short_link'::regclass
      `),
    ).toEqual([{ leading_column: 'invitation_short_link_id' }]);
    const id = randomUUID();
    await runner.query(
      `INSERT INTO short_link (id, tenant_id, code, target_url, expires_at)
       VALUES ($1, $2, 'code', 'https://example.test', now() + interval '1 day')`,
      [id, tenantId],
    );
    await runner.query(
      'UPDATE connection SET invitation_short_link_id = $1 WHERE id = $2',
      [id, connectionId],
    );
    await runner.query(
      'DELETE FROM short_link WHERE id = $1 AND tenant_id = $2',
      [id, tenantId],
    );
    expect(
      await runner.query('SELECT invitation_short_link_id FROM connection'),
    ).toEqual([{ invitation_short_link_id: null }]);
    await runner.query(
      `INSERT INTO short_link (tenant_id, code, target_url, expires_at)
       VALUES ($1, 'new-code', 'https://example.test', now() + interval '1 day')`,
      [tenantId],
    );
    await runner.query('DELETE FROM tenant WHERE id = $1', [tenantId]);
    expect(await runner.query('SELECT id FROM short_link')).toEqual([]);
  });
});
