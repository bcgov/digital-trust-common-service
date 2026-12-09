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

  it.each([
    { ids: ['invalid'] },
    { ids: ['11111111-1111-4111-8111-111111111111', 'invalid'] },
    { ids: [null] },
    { ids: [123] },
    { ids: ['11111111-1111-5111-8111-111111111111'] },
  ])('rejects invalid credential IDs: $ids', async ({ ids }) => {
    await expect(check({ ids })).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'ids',
          constraints: expect.objectContaining({ isUuid: expect.any(String) }),
        }),
      ]),
    );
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

  it('rejects UUIDs that differ only by case', async () => {
    await expect(
      check({
        ids: [
          '123e4567-e89b-42d3-a456-426614174000',
          '123E4567-E89B-42D3-A456-426614174000',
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
