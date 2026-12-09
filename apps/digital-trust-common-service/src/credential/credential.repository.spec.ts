import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';

import { Credential, CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';

describe('CredentialRepository', () => {
  let repository: CredentialRepository;
  let mockRepo: jest.Mocked<Partial<Repository<Credential>>>;
  let mockManagerUpdate: jest.Mock;
  let mockManagerSave: jest.Mock;

  beforeEach(async () => {
    mockRepo = {
      create: jest.fn(),
      save: jest.fn(),
      findOne: jest.fn(),
      find: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      manager: {
        update: (mockManagerUpdate = jest.fn()),
        save: (mockManagerSave = jest.fn()),
      } as unknown as Repository<Credential>['manager'],
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CredentialRepository,
        {
          provide: getRepositoryToken(Credential),
          useValue: mockRepo,
        },
      ],
    }).compile();

    repository = module.get(CredentialRepository);
  });

  it('create persists a new credential', async () => {
    const entity = { id: 'cred-1' } as Credential;
    (mockRepo.create as jest.Mock).mockReturnValue(entity);
    (mockRepo.save as jest.Mock).mockResolvedValue(entity);

    await expect(
      repository.create({ tenantId: 't1', operationId: 'op-1' }),
    ).resolves.toBe(entity);
    expect(mockRepo.create).toHaveBeenCalledWith({
      tenantId: 't1',
      operationId: 'op-1',
    });
    expect(mockRepo.save).toHaveBeenCalledWith(entity);
  });

  it('findById queries by id', async () => {
    await repository.findById('cred-1');
    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: { id: 'cred-1' },
    });
  });

  it('findByTenant orders by createdAt desc', async () => {
    await repository.findByTenant('t1');
    expect(mockRepo.find).toHaveBeenCalledWith({
      where: { tenantId: 't1' },
      order: { createdAt: 'DESC' },
    });
  });

  it('findByExternalId queries tenant + externalId', async () => {
    await repository.findByExternalId('t1', 'ext-1');
    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: { tenantId: 't1', externalId: 'ext-1' },
    });
  });

  it('findByIdForTenant queries tenant + id', async () => {
    await repository.findByIdForTenant('cred-1', 't1');
    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: { id: 'cred-1', tenantId: 't1' },
    });
  });

  it('findByIdForTenant locks a tenant-scoped row with a transaction manager', async () => {
    const txFindOne = jest.fn().mockResolvedValue(null);
    const txGetRepository = jest.fn().mockReturnValue({ findOne: txFindOne });
    const txManager = {
      getRepository: txGetRepository,
    } as unknown as EntityManager;

    await expect(
      repository.findByIdForTenant('cred-1', 't1', txManager),
    ).resolves.toBeNull();

    expect(txGetRepository).toHaveBeenCalledWith(Credential);
    expect(txFindOne).toHaveBeenCalledWith({
      where: { id: 'cred-1', tenantId: 't1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(mockRepo.findOne).not.toHaveBeenCalled();
  });

  it('locks the tenant-scoped ID set in database UUID order using one query', async () => {
    const rows = [{ id: 'cred-1' }] as Credential[];
    const query = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    const createQueryBuilder = jest.fn().mockReturnValue(query);
    const getRepository = jest.fn().mockReturnValue({ createQueryBuilder });
    const manager = { getRepository } as unknown as EntityManager;
    const ids = ['cred-2', 'cred-1'];

    await expect(
      repository.findByIdsForTenantForUpdate(ids, 't1', manager),
    ).resolves.toBe(rows);

    expect(getRepository).toHaveBeenCalledWith(Credential);
    expect(createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(query.where).toHaveBeenCalledWith(
      'credential.tenant_id = :tenantId',
      {
        tenantId: 't1',
      },
    );
    expect(query.andWhere).toHaveBeenCalledWith('credential.id IN (:...ids)', {
      ids,
    });
    expect(query.orderBy).toHaveBeenCalledWith('credential.id', 'ASC');
    expect(query.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(query.getMany).toHaveBeenCalledTimes(1);
  });

  it('save persists through the given transaction manager', async () => {
    const credential = { id: 'cred-1' } as Credential;
    const txSave = jest.fn().mockResolvedValue(credential);
    const txManager = {
      save: txSave,
    } as unknown as EntityManager;

    await expect(repository.save(credential, txManager)).resolves.toBe(
      credential,
    );
    expect(txSave).toHaveBeenCalledWith(credential);
    expect(mockManagerSave).not.toHaveBeenCalled();
    expect(mockRepo.save).not.toHaveBeenCalled();
  });

  it('save uses the repository manager when no transaction is supplied', async () => {
    const credential = { id: 'cred-1' } as Credential;
    mockManagerSave.mockResolvedValue(credential);

    await expect(repository.save(credential)).resolves.toBe(credential);
    expect(mockManagerSave).toHaveBeenCalledWith(credential);
  });

  it('findByProfile filters by issuance profile', async () => {
    await repository.findByProfile('t1', 'ip-1');
    expect(mockRepo.find).toHaveBeenCalledWith({
      where: { tenantId: 't1', issuanceProfileId: 'ip-1' },
      order: { createdAt: 'DESC' },
    });
  });

  describe('updateStateIfForward', () => {
    const at = new Date('2026-07-01T00:00:00.000Z');

    it('updates via a guarded write scoped to the given tenant and prior states', async () => {
      mockManagerUpdate.mockResolvedValue({ affected: 1 });

      const won = await repository.updateStateIfForward(
        'cred-1',
        't1',
        CredentialState.ISSUED,
        [CredentialState.OFFERED],
        { at },
      );

      expect(mockManagerUpdate).toHaveBeenCalledWith(
        Credential,
        {
          id: 'cred-1',
          tenantId: 't1',
          state: In([CredentialState.OFFERED]),
        },
        { state: CredentialState.ISSUED, issuedAt: at },
      );
      expect(won).toBe(true);
    });

    it('stamps revokedAt on REVOKED and no timestamp on FAILED', async () => {
      mockManagerUpdate.mockResolvedValue({ affected: 1 });

      await repository.updateStateIfForward(
        'cred-1',
        't1',
        CredentialState.REVOKED,
        [CredentialState.ISSUED],
        { at },
      );
      await repository.updateStateIfForward(
        'cred-1',
        't1',
        CredentialState.FAILED,
        [CredentialState.OFFERED],
        { at },
      );

      expect(mockManagerUpdate.mock.calls[0][2]).toEqual({
        state: CredentialState.REVOKED,
        revokedAt: at,
      });
      expect(mockManagerUpdate.mock.calls[1][2]).toEqual({
        state: CredentialState.FAILED,
      });
    });

    it('returns false when no row matched (already transitioned by another caller, or a cross-tenant id)', async () => {
      mockManagerUpdate.mockResolvedValue({ affected: 0 });

      const won = await repository.updateStateIfForward(
        'cred-1',
        't1',
        CredentialState.ISSUED,
        [CredentialState.OFFERED],
        { at },
      );

      expect(won).toBe(false);
    });

    it('runs the update through the given manager, e.g. inside a transaction', async () => {
      const txUpdate = jest.fn().mockResolvedValue({ affected: 1 });
      const txManager = { update: txUpdate } as unknown as EntityManager;

      const won = await repository.updateStateIfForward(
        'cred-1',
        't1',
        CredentialState.ISSUED,
        [CredentialState.OFFERED],
        { at },
        txManager,
      );

      expect(txUpdate).toHaveBeenCalledWith(
        Credential,
        {
          id: 'cred-1',
          tenantId: 't1',
          state: In([CredentialState.OFFERED]),
        },
        { state: CredentialState.ISSUED, issuedAt: at },
      );
      expect(mockManagerUpdate).not.toHaveBeenCalled();
      expect(won).toBe(true);
    });
  });

  it('existsByConnectorId returns true when at least one credential references the connector', async () => {
    (mockRepo.count as jest.Mock).mockResolvedValue(2);

    await expect(repository.existsByConnectorId('connector-1')).resolves.toBe(
      true,
    );
    expect(mockRepo.count).toHaveBeenCalledWith({
      where: { connectorId: 'connector-1' },
    });
  });

  it('existsByConnectorId returns false when no credential references the connector', async () => {
    (mockRepo.count as jest.Mock).mockResolvedValue(0);

    await expect(repository.existsByConnectorId('connector-1')).resolves.toBe(
      false,
    );
  });
});
