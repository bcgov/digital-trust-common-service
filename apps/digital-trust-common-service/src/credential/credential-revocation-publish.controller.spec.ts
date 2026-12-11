import { JwtGuard, ScopeGuard, TenantGuard } from '@app/auth';
import {
  BadRequestException,
  CanActivate,
  HttpStatus,
  NotFoundException,
  NotImplementedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';

import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { CredentialRevocationPublishController } from './credential-revocation-publish.controller';
import { CredentialRevocationPublishService } from './credential-revocation-publish.service';

class AllowGuard implements CanActivate {
  public canActivate(): boolean {
    return true;
  }
}

describe('CredentialRevocationPublishController', () => {
  let controller: CredentialRevocationPublishController;
  let mockPublish: jest.Mock;
  let res: jest.Mocked<Pick<Response, 'status'>>;

  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174002';
  const idempotencyKey = '11111111-1111-4111-8111-111111111111';
  const createdAt = new Date('2024-01-01T00:00:00.000Z');

  const buildSubmission = (
    state: OperationState,
    statusCode: HttpStatus.OK | HttpStatus.ACCEPTED = HttpStatus.OK,
  ): {
    statusCode: HttpStatus.OK | HttpStatus.ACCEPTED;
    body: OperationResponseDto;
  } => ({
    statusCode,
    body: OperationResponseDto.fromEntity({
      id: 'publish-op-1',
      tenantId,
      batchId: null,
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state,
      request: { method: 'POST', path: '/publish', body: {} },
      result: null,
      externalId: null,
      viewedAt: null,
      expiresAt: new Date('2024-01-04T00:00:00.000Z'),
      createdAt,
      updatedAt: createdAt,
    } as Operation),
  });

  beforeEach(async () => {
    mockPublish = jest.fn();
    res = { status: jest.fn().mockReturnThis() };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CredentialRevocationPublishController],
      providers: [
        {
          provide: CredentialRevocationPublishService,
          useValue: { publish: mockPublish },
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

    controller = module.get(CredentialRevocationPublishController);
  });

  it('passes a null filter and responds 200 for a terminal operation', async () => {
    mockPublish.mockResolvedValue(
      buildSubmission(OperationState.COMPLETED, HttpStatus.OK),
    );

    const result = await controller.publish(
      tenantId,
      {},
      undefined,
      res as unknown as Response,
    );

    expect(mockPublish).toHaveBeenCalledWith(
      tenantId,
      { issuanceProfileId: null },
      undefined,
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(result.state).toBe(OperationState.COMPLETED);
  });

  it('passes the profile filter and responds 202 while in flight', async () => {
    mockPublish.mockResolvedValue(
      buildSubmission(OperationState.PENDING, HttpStatus.ACCEPTED),
    );

    await controller.publish(
      tenantId,
      { issuanceProfileId: profileId },
      undefined,
      res as unknown as Response,
    );

    expect(mockPublish).toHaveBeenCalledWith(
      tenantId,
      { issuanceProfileId: profileId },
      undefined,
    );
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('propagates service errors', async () => {
    mockPublish.mockRejectedValue(new NotImplementedException());

    await expect(
      controller.publish(tenantId, {}, undefined, res as unknown as Response),
    ).rejects.toBeInstanceOf(NotImplementedException);
  });

  it('returns 404 when the issuance profile is not found', async () => {
    mockPublish.mockRejectedValue(
      new NotFoundException(`Issuance profile '${profileId}' not found`),
    );

    await expect(
      controller.publish(
        tenantId,
        { issuanceProfileId: profileId },
        undefined,
        res as unknown as Response,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('forwards a valid UUIDv4 Idempotency-Key to the service', async () => {
    mockPublish.mockResolvedValue(
      buildSubmission(OperationState.COMPLETED, HttpStatus.OK),
    );

    await controller.publish(
      tenantId,
      {},
      idempotencyKey,
      res as unknown as Response,
    );

    expect(mockPublish).toHaveBeenCalledWith(
      tenantId,
      { issuanceProfileId: null },
      idempotencyKey,
    );
  });

  it('rejects a non-UUIDv4 Idempotency-Key with 400', async () => {
    await expect(
      controller.publish(
        tenantId,
        {},
        'not-a-uuid',
        res as unknown as Response,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mockPublish).not.toHaveBeenCalled();
  });
});
