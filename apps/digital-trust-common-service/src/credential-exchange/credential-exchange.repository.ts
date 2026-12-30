import {
  CredentialExchangeState,
  hasIssuedCredential,
  normalizeAgentState,
} from '@app/credential-ports';
import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';

import {
  CredentialExchange,
  ExchangeCleanupState,
} from './credential-exchange.entity';
import type {
  ExchangeState,
  IssueSubmission,
} from './credential-exchange.entity';

const STATE_RANK: Record<ExchangeState, number> = {
  pending: 0,
  [CredentialExchangeState.ProposalSent]: 1,
  [CredentialExchangeState.OfferSent]: 2,
  [CredentialExchangeState.OfferReceived]: 2,
  [CredentialExchangeState.RequestSent]: 3,
  [CredentialExchangeState.RequestReceived]: 3,
  [CredentialExchangeState.CredentialIssued]: 4,
  [CredentialExchangeState.CredentialReceived]: 4,
  [CredentialExchangeState.Done]: 5,
  [CredentialExchangeState.Abandoned]: 5,
  failed: 5,
};

export interface ExchangeTransition {
  readonly exchangeId: string;
  readonly from: ExchangeState;
  readonly to: ExchangeState;
}

function isExchangeState(state: string): state is ExchangeState {
  return Object.prototype.hasOwnProperty.call(STATE_RANK, state);
}

// States only move forward, and a failure cannot undo an issued credential.
function canAdvance(from: ExchangeState, next: ExchangeState): boolean {
  const isFailure =
    next === 'failed' || next === CredentialExchangeState.Abandoned;
  return (
    STATE_RANK[next] > STATE_RANK[from] &&
    !(isFailure && hasIssuedCredential(from))
  );
}

@Injectable()
export class CredentialExchangeRepository {
  public constructor(
    @InjectRepository(CredentialExchange)
    private readonly repository: Repository<CredentialExchange>,
  ) {}

  public async create(
    data: Partial<CredentialExchange>,
    manager: EntityManager,
  ): Promise<CredentialExchange> {
    return manager.save(
      CredentialExchange,
      manager.create(CredentialExchange, data),
    );
  }

  public findForTenant(
    tenantId: string,
    id: string,
  ): Promise<CredentialExchange | null> {
    return this.repository.findOne({ where: { tenantId, id } });
  }

  public lock(
    tenantId: string,
    id: string,
    manager: EntityManager,
  ): Promise<CredentialExchange | null> {
    return manager.findOne(CredentialExchange, {
      where: { tenantId, id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  public save(
    exchange: CredentialExchange,
    manager: EntityManager,
  ): Promise<CredentialExchange> {
    return manager.save(exchange);
  }

  public async setSubmission(
    tenantId: string,
    id: string,
    state: IssueSubmission,
  ): Promise<void> {
    await this.repository.update(
      { tenantId, id, issueSubmission: 'submitting' },
      { issueSubmission: state },
    );
  }

  public async setCleanupState(
    tenantId: string,
    connectorId: string,
    id: string,
    externalId: string,
    state: ExchangeCleanupState,
    manager: EntityManager,
  ): Promise<void> {
    const exchange = await manager.findOne(CredentialExchange, {
      where: { tenantId, connectorId, id, externalId, role: 'issuer' },
      lock: { mode: 'pessimistic_write' },
    });
    if (!exchange) {
      throw new ConflictException('Exchange cleanup correlation changed');
    }
    if (exchange.cleanupState === ExchangeCleanupState.COMPLETED) return;
    exchange.cleanupState = state;
    await manager.save(exchange);
  }

  public async findForCleanup(
    tenantId: string,
    connectorId: string,
    externalId: string,
    manager: EntityManager,
    id?: string,
  ): Promise<CredentialExchange | null> {
    return manager.findOne(CredentialExchange, {
      where: {
        tenantId,
        connectorId,
        externalId,
        ...(id ? { id } : {}),
        role: 'issuer',
      },
      lock: { mode: 'pessimistic_write' },
    });
  }

  public async markFailed(
    tenantId: string,
    id: string,
    manager: EntityManager,
  ): Promise<void> {
    const exchange = await this.lock(tenantId, id, manager);
    if (exchange && canAdvance(exchange.state, 'failed')) {
      exchange.state = 'failed';
      await this.save(exchange, manager);
    }
  }

  public async observe(
    tenantId: string,
    connectorId: string,
    externalId: string,
    state: string,
    manager: EntityManager,
    id?: string,
  ): Promise<ExchangeTransition | null> {
    const next = normalizeAgentState(state);
    const exchange = await manager.findOne(CredentialExchange, {
      where: id
        ? { tenantId, connectorId, id }
        : { tenantId, connectorId, externalId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!exchange) return null;
    if (exchange.externalId && exchange.externalId !== externalId) {
      throw new ConflictException('Exchange backend correlation changed');
    }
    const transition =
      isExchangeState(next) && canAdvance(exchange.state, next)
        ? { exchangeId: exchange.id, from: exchange.state, to: next }
        : null;
    exchange.externalId = externalId;
    exchange.state = transition?.to ?? exchange.state;
    if (
      isExchangeState(next) &&
      hasIssuedCredential(exchange.state) &&
      exchange.issueSubmission !== 'not-submitted'
    ) {
      exchange.issueSubmission = 'submitted';
    }
    await manager.save(exchange);
    return transition;
  }
}
