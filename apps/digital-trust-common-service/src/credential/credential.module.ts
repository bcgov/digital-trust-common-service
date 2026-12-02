import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { CredentialExchange } from '../credential-exchange/credential-exchange.entity';
import { CredentialExchangeRepository } from '../credential-exchange/credential-exchange.repository';

import { CredentialRevokeIdempotency } from './credential-revoke-idempotency.entity';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';
import { Credential } from './credential.entity';
import { CredentialRepository } from './credential.repository';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Credential,
      CredentialExchange,
      CredentialRevokeIdempotency,
    ]),
  ],
  providers: [
    CredentialRepository,
    CredentialExchangeRepository,
    CredentialRevokeIdempotencyRepository,
  ],
  exports: [
    CredentialRepository,
    CredentialExchangeRepository,
    CredentialRevokeIdempotencyRepository,
  ],
})
export class CredentialModule {}
