import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PublishRevocationsRequestDto } from './publish-revocations-request.dto';

describe('PublishRevocationsRequestDto', () => {
  const run = (body: unknown) =>
    validate(plainToInstance(PublishRevocationsRequestDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('accepts an empty body', async () => {
    expect(await run({})).toHaveLength(0);
  });

  it('accepts and maps a snake_case profile id', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174002';
    const dto = plainToInstance(PublishRevocationsRequestDto, {
      issuance_profile_id: id,
    });

    expect(await run({ issuance_profile_id: id })).toHaveLength(0);
    expect(dto.issuanceProfileId).toBe(id);
  });

  it.each([
    [{ issuance_profile_id: 'nope' }],
    [{ issuance_profile_id: null }],
    [{ unknown: true }],
  ])('rejects %j', async (body) => {
    expect((await run(body)).length).toBeGreaterThan(0);
  });
});
