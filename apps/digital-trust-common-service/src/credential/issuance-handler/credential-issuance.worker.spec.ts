import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import { JobsService } from '../../jobs/jobs.service';
import { Credential, CredentialState } from '../credential.entity';
import { CredentialRepository } from '../credential.repository';

import {
  CREDENTIAL_ISSUANCE_HANDLERS,
  CredentialIssuanceWorker,
} from './credential-issuance.worker';

describe('CredentialIssuanceWorker', () => {
  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const credentialId = '123e4567-e89b-42d3-a456-426614174002';
  const findByIdForTenant = jest.fn();
  const handle = jest.fn();
  const registerWorker = jest.fn();
  let worker: CredentialIssuanceWorker;

  beforeEach(async () => {
    jest.resetAllMocks();
    findByIdForTenant.mockResolvedValue(
      Object.assign(new Credential(), {
        id: credentialId,
        tenantId,
        state: CredentialState.ISSUED,
        format: CredentialDefinitionFormat.ANONCREDS,
      }),
    );
    const module = await Test.createTestingModule({
      providers: [
        CredentialIssuanceWorker,
        { provide: JobsService, useValue: { registerWorker } },
        {
          provide: ConfigService,
          useValue: new ConfigService({ PG_BOSS_WORKERS_ENABLED: 'false' }),
        },
        { provide: CredentialRepository, useValue: { findByIdForTenant } },
        {
          provide: CREDENTIAL_ISSUANCE_HANDLERS,
          useValue: [{ format: CredentialDefinitionFormat.ANONCREDS, handle }],
        },
      ],
    }).compile();
    worker = module.get(CredentialIssuanceWorker);
  });

  it('respects disabled workers on API-only pods', async () => {
    await worker.onModuleInit();
    expect(registerWorker).toHaveBeenCalledWith(
      'credential.issuance',
      expect.any(Function),
      { enabled: false },
    );
  });

  it('loads the credential within its tenant and invokes its format handler', async () => {
    await worker.process({ tenantId, credentialId });
    expect(findByIdForTenant).toHaveBeenCalledWith(credentialId, tenantId);
    expect(handle).toHaveBeenCalledWith(
      expect.objectContaining({ id: credentialId, tenantId }),
    );
  });

  it('rejects invalid IDs before looking up credentials', async () => {
    await expect(
      worker.process({ tenantId: '', credentialId }),
    ).rejects.toThrow('Invalid credential issuance job');
    expect(findByIdForTenant).not.toHaveBeenCalled();
  });

  it('never invokes a handler when the credential is missing from the tenant', async () => {
    findByIdForTenant.mockResolvedValue(null);
    await expect(worker.process({ tenantId, credentialId })).rejects.toThrow(
      'not found for tenant',
    );
    expect(handle).not.toHaveBeenCalled();
  });

  it('propagates handler failure for queue retries', async () => {
    handle.mockRejectedValue(new Error('connector unavailable'));
    await expect(worker.process({ tenantId, credentialId })).rejects.toThrow(
      'connector unavailable',
    );
  });
});
