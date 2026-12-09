import type { Server } from 'node:http';

import { JwtGuard, ScopeGuard, TenantGuard } from '@app/auth';
import { RequestContextService } from '@app/common/context/request-context.service';
import { CanActivate, HttpStatus, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { instanceToPlain } from 'class-transformer';
import type { Response } from 'express';
import request from 'supertest';

import { configureApp } from '../app.config';
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { CredentialRevokeController } from './credential-revoke.controller';
import { CredentialRevokeService } from './credential-revoke.service';

class AllowGuard implements CanActivate {
  public canActivate(): boolean {
    return true;
  }
}

describe('CredentialRevokeController', () => {
  let controller: CredentialRevokeController;
  let app: INestApplication<Server>;
  let mockRevoke: jest.Mock;
  let res: jest.Mocked<Pick<Response, 'status'>>;

  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const credentialId = '123e4567-e89b-42d3-a456-426614174000';
  const operation = Object.assign(new Operation(), {
    id: '22222222-2222-4222-8222-222222222222',
    batchId: null,
    type: OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH,
    state: OperationState.COMPLETED,
    steps: [],
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
    updatedAt: new Date('2024-01-01T00:00:00.000Z'),
    result: {
      results: [
        { credential_id: credentialId, status: 'marked_for_revocation' },
      ],
    },
  });

  beforeEach(async () => {
    mockRevoke = jest.fn();
    res = { status: jest.fn().mockReturnThis() };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CredentialRevokeController],
      providers: [
        ConfigService,
        RequestContextService,
        {
          provide: CredentialRevokeService,
          useValue: { revoke: mockRevoke },
        },
      ],
    })
      .overrideGuard(JwtGuard)
      .useClass(AllowGuard)
      .overrideGuard(ScopeGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantStatusGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantTierRateLimitGuard)
      .useClass(AllowGuard)
      .compile();

    controller = module.get(CredentialRevokeController);
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('passes the batch and idempotency key to the service and responds 200', async () => {
    mockRevoke.mockResolvedValue({
      statusCode: HttpStatus.OK,
      body: OperationResponseDto.fromEntity(operation),
    });

    const result = await controller.revoke(
      tenantId,
      { ids: [credentialId] },
      '11111111-1111-4111-8111-111111111111',
      res as unknown as Response,
    );

    expect(mockRevoke).toHaveBeenCalledWith(
      tenantId,
      [credentialId],
      '11111111-1111-4111-8111-111111111111',
      undefined,
    );
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(instanceToPlain(result)).toEqual(
      instanceToPlain(OperationResponseDto.fromEntity(operation)),
    );
  });

  it.each([undefined, '11111111-1111-4111-8111-111111111111'])(
    'accepts a request with idempotency key %s',
    async (idempotencyKey) => {
      const body = OperationResponseDto.fromEntity(operation);
      mockRevoke.mockResolvedValue({ statusCode: HttpStatus.OK, body });
      const submission = request(app.getHttpServer())
        .post(`/api/v1/tenants/${tenantId}/credentials/revoke`)
        .send({ ids: [credentialId] });
      if (idempotencyKey !== undefined) {
        submission.set('Idempotency-Key', idempotencyKey);
      }

      const response = await submission.expect(HttpStatus.OK);
      expect(response.body).toMatchObject({
        id: operation.id,
        batch_id: null,
        type: OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH,
        state: OperationState.COMPLETED,
        result: operation.result,
      });

      expect(mockRevoke).toHaveBeenCalledWith(
        tenantId,
        [credentialId],
        idempotencyKey,
        undefined,
      );
    },
  );

  it.each(['invalid', '', '11111111-1111-5111-8111-111111111111'])(
    'rejects invalid idempotency key %s before calling the service',
    async (idempotencyKey) => {
      await request(app.getHttpServer())
        .post(`/api/v1/tenants/${tenantId}/credentials/revoke`)
        .set('Idempotency-Key', idempotencyKey)
        .send({ ids: [credentialId] })
        .expect(HttpStatus.BAD_REQUEST);

      expect(mockRevoke).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ids: ['invalid'] },
    { ids: [credentialId, 'invalid'] },
    { ids: [null] },
    { ids: [123] },
    { ids: ['11111111-1111-5111-8111-111111111111'] },
  ])(
    'rejects invalid credential IDs $ids before calling the service',
    async ({ ids }) => {
      await request(app.getHttpServer())
        .post(`/api/v1/tenants/${tenantId}/credentials/revoke`)
        .send({ ids })
        .expect(HttpStatus.BAD_REQUEST);

      expect(mockRevoke).not.toHaveBeenCalled();
    },
  );
});
