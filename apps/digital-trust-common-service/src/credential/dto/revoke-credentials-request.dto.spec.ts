import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RevokeCredentialsRequestDto } from './revoke-credentials-request.dto';

describe('RevokeCredentialsRequestDto', () => {
  const check = (value: unknown) =>
    validate(plainToInstance(RevokeCredentialsRequestDto, value), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('accepts distinct credential UUIDs', async () => {
    await expect(
      check({
        ids: [
          '11111111-1111-4111-8111-111111111111',
          '22222222-2222-4222-8222-222222222222',
        ],
      }),
    ).resolves.toHaveLength(0);
  });

  it.each([true, false])('accepts publish: %s', async (publish) => {
    await expect(
      check({
        ids: ['11111111-1111-4111-8111-111111111111'],
        publish,
      }),
    ).resolves.toHaveLength(0);
  });

  it.each([null, 'true', 1])(
    'rejects non-boolean publish: %s',
    async (publish) => {
      await expect(
        check({
          ids: ['11111111-1111-4111-8111-111111111111'],
          publish,
        }),
      ).resolves.not.toHaveLength(0);
    },
  );

  it('rejects an empty ID list', async () => {
    await expect(check({ ids: [] })).resolves.not.toHaveLength(0);
  });

  it('rejects non-UUID IDs', async () => {
    await expect(check({ ids: ['invalid'] })).resolves.not.toHaveLength(0);
  });

  it('rejects duplicate IDs', async () => {
    await expect(
      check({
        ids: [
          '11111111-1111-4111-8111-111111111111',
          '11111111-1111-4111-8111-111111111111',
        ],
      }),
    ).resolves.not.toHaveLength(0);
  });

  it('rejects lists with more than 500 IDs', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => {
      const suffix = String(index + 1).padStart(12, '0');
      return `11111111-1111-4111-8111-${suffix}`;
    });

    await expect(check({ ids })).resolves.not.toHaveLength(0);
  });

  it('rejects unknown request properties', async () => {
    await expect(
      check({
        ids: ['11111111-1111-4111-8111-111111111111'],
        extra: true,
      }),
    ).resolves.not.toHaveLength(0);
  });
});
