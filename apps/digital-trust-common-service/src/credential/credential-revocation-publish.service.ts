import { Injectable, NotImplementedException } from '@nestjs/common';

import { Operation } from '../operation/operation.entity';

import type { PublishRevocationsFilter } from './credential-revocation-publish.pure';

/**
 * I/O boundary for publishing revocation deltas. The contract is fixed here;
 * profile lookup, adapter publishing, and operation persistence arrive with
 * the publish logic (CT-05.6), driven by the pure helpers in
 * `credential-revocation-publish.pure.ts`.
 */
@Injectable()
export class CredentialRevocationPublishService {
  public publish(
    _tenantId: string,
    _filter: PublishRevocationsFilter,
  ): Promise<Operation> {
    return Promise.reject(
      new NotImplementedException('Revocation publishing is not implemented'),
    );
  }
}
