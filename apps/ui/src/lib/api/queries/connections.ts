import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import {
  createInvitation,
  deleteConnection,
  getConnection,
  listConnections,
  type CreateInvitationRequest,
  type ListConnectionsParams,
} from '../resources/connections';

export const connectionKeys = {
  all: ['connections'] as const,
  list: (tenantId: string, params: ListConnectionsParams) =>
    [...connectionKeys.all, 'list', tenantId, params] as const,
  pages: (tenantId: string, params: Omit<ListConnectionsParams, 'cursor'>) =>
    [...connectionKeys.all, 'pages', tenantId, params] as const,
  detail: (tenantId: string, connectionId: string) =>
    [...connectionKeys.all, 'detail', tenantId, connectionId] as const,
};

export function useConnection(
  tenantId: string,
  connectionId: string,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: connectionKeys.detail(tenantId, connectionId),
    queryFn: () => getConnection(tenantId, connectionId),
    enabled: Boolean(tenantId && connectionId) && options.enabled !== false,
    refetchOnMount: 'always',
  });
}

export function useDeleteConnection(tenantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (connectionId: string) =>
      deleteConnection(tenantId, connectionId),
    onSuccess: async (_data, connectionId) => {
      queryClient.removeQueries({
        queryKey: connectionKeys.detail(tenantId, connectionId),
        exact: true,
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [...connectionKeys.all, 'list', tenantId],
        }),
        queryClient.invalidateQueries({
          queryKey: [...connectionKeys.all, 'pages', tenantId],
        }),
      ]);
    },
  });
}

export function useCreateInvitation(tenantId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateInvitationRequest) =>
      createInvitation(tenantId, body),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: [...connectionKeys.all, 'list', tenantId],
        }),
        queryClient.invalidateQueries({
          queryKey: [...connectionKeys.all, 'pages', tenantId],
        }),
      ]),
  });
}

export function useConnections(
  tenantId: string | undefined,
  params: ListConnectionsParams = {},
) {
  return useQuery({
    queryKey: connectionKeys.list(tenantId ?? '', params),
    queryFn: () => {
      if (!tenantId) throw new Error('Tenant id is required');
      return listConnections(tenantId, params);
    },
    enabled: Boolean(tenantId),
  });
}

export function useConnectionPages(
  tenantId: string | undefined,
  params: Omit<ListConnectionsParams, 'cursor'>,
  options: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: connectionKeys.pages(tenantId ?? '', params),
    queryFn: ({ pageParam }) => {
      if (!tenantId) throw new Error('Tenant id is required');
      return listConnections(tenantId, { ...params, cursor: pageParam });
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) =>
      page.pagination.has_more
        ? (page.pagination.next_cursor ?? undefined)
        : undefined,
    enabled: Boolean(tenantId) && options.enabled !== false,
    refetchInterval: 2_000,
    refetchIntervalInBackground: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
}
