import { apiClient } from '../client';
import { ApiError } from '../errors';
import { normalizePage, type CursorParams, type Page } from '../pagination';
import type { components } from '../types.gen';

import i18n from '@/lib/i18n';

export type Connection = components['schemas']['Connection'];
export type ConnectionState = components['schemas']['ConnectionState'];
export type CreateInvitationRequest = Pick<
  components['schemas']['CreateConnectionRequest'],
  'connector_id' | 'metadata'
>;

export interface ListConnectionsParams extends CursorParams {
  state?: ConnectionState;
}

export async function listConnections(
  tenantId: string,
  params: ListConnectionsParams = {},
): Promise<Page<Connection>> {
  const response = await apiClient.get<unknown>(
    `/tenants/${tenantId}/connections`,
    { params },
  );
  return normalizePage<Connection>(response.data);
}

export async function getConnection(
  tenantId: string,
  connectionId: string,
): Promise<Connection> {
  const response = await apiClient.get<Connection>(
    `/tenants/${tenantId}/connections/${connectionId}`,
  );
  return response.data;
}

export async function deleteConnection(
  tenantId: string,
  connectionId: string,
): Promise<void> {
  await apiClient.delete(`/tenants/${tenantId}/connections/${connectionId}`);
}

export async function createInvitation(
  tenantId: string,
  body: CreateInvitationRequest,
): Promise<{ url: string; shortUrl?: string; shortExpiresAt?: string }> {
  const { data: operation } = await apiClient.post<
    components['schemas']['Operation']
  >(`/tenants/${tenantId}/connections`, body);
  if (operation.state === 'failed') {
    throw new ApiError({
      code: operation.result?.code ?? 'CONNECTION_CREATE_FAILED',
      message: operation.result?.message ?? i18n.t('connections.create.failed'),
    });
  }
  const url = operation.result?.invitation_url;
  if (
    operation.state !== 'completed' ||
    typeof url !== 'string' ||
    !url.trim()
  ) {
    throw new ApiError({
      code: 'INVALID_INVITATION_RESPONSE',
      message: i18n.t('connections.create.invalidResponse'),
    });
  }
  const shortUrl = operation.result?.short_invitation_url;
  const shortExpiresAt = operation.result?.short_invitation_expires_at;
  if (shortUrl !== undefined || shortExpiresAt !== undefined) {
    if (
      typeof shortUrl !== 'string' ||
      !shortUrl.trim() ||
      typeof shortExpiresAt !== 'string' ||
      Number.isNaN(Date.parse(shortExpiresAt))
    ) {
      throw new ApiError({
        code: 'INVALID_INVITATION_RESPONSE',
        message: i18n.t('connections.create.invalidResponse'),
      });
    }
    return { url, shortUrl, shortExpiresAt };
  }
  return { url };
}
