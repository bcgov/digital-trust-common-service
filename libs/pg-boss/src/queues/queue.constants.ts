import type { QueuePolicy } from 'pg-boss';

/**
 * Canonical pg-boss queue names (ME-01).
 */
export const JOB_QUEUES = {
  DEFINITION_REGISTER: 'credential-definition.register',
  CREDENTIAL_ISSUANCE: 'credential.issuance',
  CREDENTIAL_EXCHANGE_CLEANUP: 'credential-exchange.cleanup',
  PROTOCOL_STATE_CHANGE: 'protocol.state-change',
  CREDENTIAL_BULK_ITEM: 'credential.bulk-item',
  WEBHOOK_DISPATCH: 'webhook.dispatch',
  EMAIL_SEND: 'email.send',
  AUDIT_WRITE: 'audit.write',
  AUDIT_PARTITION_MAINTAIN: 'audit.partition-maintain',
  TENANT_STATUS_CHANGE: 'tenant.status-change',
  TENANT_CONFIG_CHANGE: 'tenant.config-change',
  RATE_LIMIT_PRUNE: 'rate-limit.prune',
  SHORT_LINK_PURGE: 'short-link.purge',
} as const;

export type JobQueueName = (typeof JOB_QUEUES)[keyof typeof JOB_QUEUES];

export const JOB_DEAD_LETTER_QUEUES = {
  DEFINITION_REGISTER: 'credential-definition.register.dlq',
  CREDENTIAL_ISSUANCE: 'credential.issuance.dlq',
  CREDENTIAL_EXCHANGE_CLEANUP: 'credential-exchange.cleanup.dlq',
  PROTOCOL_STATE_CHANGE: 'protocol.state-change.dlq',
  CREDENTIAL_BULK_ITEM: 'credential.bulk-item.dlq',
  WEBHOOK_DISPATCH: 'webhook.dispatch.dlq',
  EMAIL_SEND: 'email.send.dlq',
  AUDIT_WRITE: 'audit.write.dlq',
  AUDIT_PARTITION_MAINTAIN: 'audit.partition-maintain.dlq',
  TENANT_STATUS_CHANGE: 'tenant.status-change.dlq',
  TENANT_CONFIG_CHANGE: 'tenant.config-change.dlq',
  RATE_LIMIT_PRUNE: 'rate-limit.prune.dlq',
  SHORT_LINK_PURGE: 'short-link.purge.dlq',
} as const;

export type QueueDefinition = {
  name: JobQueueName;
  deadLetter: string;
  retryLimit: number;
  retryDelay: number;
  retryBackoff: boolean;
  policy?: QueuePolicy;
};

export const QUEUE_DEFINITIONS: QueueDefinition[] = [
  {
    name: JOB_QUEUES.SHORT_LINK_PURGE,
    deadLetter: JOB_DEAD_LETTER_QUEUES.SHORT_LINK_PURGE,
    retryLimit: 3,
    retryDelay: 60,
    retryBackoff: true,
    policy: 'exclusive',
  },
  {
    name: JOB_QUEUES.CREDENTIAL_ISSUANCE,
    deadLetter: JOB_DEAD_LETTER_QUEUES.CREDENTIAL_ISSUANCE,
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
    policy: 'stately',
  },
  {
    name: JOB_QUEUES.CREDENTIAL_EXCHANGE_CLEANUP,
    deadLetter: JOB_DEAD_LETTER_QUEUES.CREDENTIAL_EXCHANGE_CLEANUP,
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
    policy: 'stately',
  },
  {
    name: JOB_QUEUES.DEFINITION_REGISTER,
    deadLetter: JOB_DEAD_LETTER_QUEUES.DEFINITION_REGISTER,
    retryLimit: 0,
    retryDelay: 30,
    retryBackoff: false,
    policy: 'stately',
  },
  {
    name: JOB_QUEUES.PROTOCOL_STATE_CHANGE,
    deadLetter: JOB_DEAD_LETTER_QUEUES.PROTOCOL_STATE_CHANGE,
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.CREDENTIAL_BULK_ITEM,
    deadLetter: JOB_DEAD_LETTER_QUEUES.CREDENTIAL_BULK_ITEM,
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.WEBHOOK_DISPATCH,
    deadLetter: JOB_DEAD_LETTER_QUEUES.WEBHOOK_DISPATCH,
    retryLimit: 5,
    retryDelay: 60,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.EMAIL_SEND,
    deadLetter: JOB_DEAD_LETTER_QUEUES.EMAIL_SEND,
    retryLimit: 3,
    retryDelay: 60,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.AUDIT_WRITE,
    deadLetter: JOB_DEAD_LETTER_QUEUES.AUDIT_WRITE,
    retryLimit: 5,
    retryDelay: 15,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.AUDIT_PARTITION_MAINTAIN,
    deadLetter: JOB_DEAD_LETTER_QUEUES.AUDIT_PARTITION_MAINTAIN,
    retryLimit: 3,
    retryDelay: 60,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.TENANT_STATUS_CHANGE,
    deadLetter: JOB_DEAD_LETTER_QUEUES.TENANT_STATUS_CHANGE,
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.TENANT_CONFIG_CHANGE,
    deadLetter: JOB_DEAD_LETTER_QUEUES.TENANT_CONFIG_CHANGE,
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
  },
  {
    name: JOB_QUEUES.RATE_LIMIT_PRUNE,
    deadLetter: JOB_DEAD_LETTER_QUEUES.RATE_LIMIT_PRUNE,
    retryLimit: 3,
    retryDelay: 60,
    retryBackoff: true,
  },
];
