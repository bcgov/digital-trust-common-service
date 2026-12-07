import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ConnectorType } from '../../connection/connection.entity';

import { CreateConnectorCredentialDto } from './create-connector.dto';
import { UpdateConnectorCredentialDto } from './update-connector.dto';

describe.each([
  {
    operation: 'create',
    build: (name: unknown) =>
      plainToInstance(CreateConnectorCredentialDto, {
        name,
        connector_type: ConnectorType.TRACTION,
        endpoint_url: 'https://traction.example.com',
        credentials: { api_key: 'test-placeholder' },
      }),
  },
  {
    operation: 'update',
    build: (name: unknown) =>
      plainToInstance(UpdateConnectorCredentialDto, { name }),
  },
])('$operation connector friendly name', ({ build }) => {
  it.each([undefined, null, 'Primary issuer', 'a'.repeat(255)])(
    'accepts an optional name of valid length (%p)',
    async (name) => {
      await expect(
        validate(build(name), {
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      ).resolves.toHaveLength(0);
    },
  );

  it.each(['', 'a'.repeat(256), 42])(
    'rejects an invalid name (%p)',
    async (name) => {
      const errors = await validate(build(name));

      expect(errors).toEqual([expect.objectContaining({ property: 'name' })]);
    },
  );
});

describe('UpdateConnectorDto', () => {
  it('accepts a webhook-secret-only credential update', async () => {
    const dto = plainToInstance(UpdateConnectorCredentialDto, {
      credentials: { webhook_secret: 'rotation-test-placeholder' },
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it.each(['api_key', 'traction_tenant_id', 'webhook_secret'])(
    'rejects null for the %s credential field',
    async (field) => {
      const dto = plainToInstance(UpdateConnectorCredentialDto, {
        credentials: { [field]: null },
      });

      await expect(validate(dto)).resolves.not.toHaveLength(0);
    },
  );

  it('rejects null credentials and endpoint values', async () => {
    const nullCredentials = plainToInstance(UpdateConnectorCredentialDto, {
      credentials: null,
    });
    const nullEndpoint = plainToInstance(UpdateConnectorCredentialDto, {
      endpoint_url: null,
    });

    await expect(validate(nullCredentials)).resolves.not.toHaveLength(0);
    await expect(validate(nullEndpoint)).resolves.not.toHaveLength(0);
  });
});
