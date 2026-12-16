import type { TicketSubmission } from '@/lib/ticketImages';
import { useCallback, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient, QueryClient } from '@tanstack/react-query';
import { api, CustomFieldInput, PaginatedResponse, TicketRow } from '@/lib/api';
import { Ticket, TicketStatus, TicketPriority } from '@/types/ticket';
import { ticketInsertSchema, ticketUpdateSchema, getValidationError } from '@/lib/validations';
import { mapTicketRow } from '@/lib/mapTicket';
import { getErrorStatus } from '@/lib/apiErrorStatus';
import { invalidateTicketDerived } from '@/hooks/invalidateTicketDerived';
import { toast } from 'sonner';

interface UseTicketsOptions {
  page?: number;
  limit?: number;
  status?: TicketStatus | 'all' | (string & {}); // tillåter komma-separerad multi-status, t.ex. "open,waiting"
  priority?: TicketPriority | 'all';
  category?: string | 'all';
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  dateField?: 'created_at' | 'updated_at' | 'closed_at';
  checklist?: string;
  sortBy?: 'createdAt' | 'status' | 'priority' | 'category';
  sortDir?: 'asc' | 'desc';
  company_id?: string;
  assigned_to?: string;
  requester_id?: string;
}

// Fält som formuläret skickar i snake_case vid tilldelning/företag.
interface TicketWriteExtras {
  submission?: TicketSubmission;
  assigned_to?: string | null;
  company_id?: string | null;
}

export type TicketUpdates = Partial<Ticket> & TicketWriteExtras;
export type NewTicket = Omit<Ticket, 'id' | 'createdAt' | 'updatedAt'> & { selfService?: boolean; assigned_to?: string; company_id?: string; submission?: TicketSubmission };
export type BulkTicketUpdates = { status?: string; priority?: string; category_id?: string | null; assigned_to?: string | null };

interface TicketListData {
  tickets: Ticket[];
  pagination: PaginatedResponse<TicketRow>['pagination'] | null;
}

// Servern svarar 403 när användaren varken är admin, tilldelad, skapare eller
// ärendet är otilldelat — visa en tydlig svensk text i stället för serverns.
export function ticketWriteErrorMessage(error: Error, fallback: string): string {
  if (getErrorStatus(error) === 403) return 'Du har inte behörighet att ändra det här ärendet';
  return error.message || fallback;
}

// Apply a camelCase Partial<Ticket> patch onto a raw snake_case TicketRow.
// Lets the single-ticket detail cache be patched optimistically so the UI
// reflects a status/category/solution change instantly, instead of waiting for
// a network round-trip — the difference between "instant" and 30s on a slow
// VPN/5G link.
function applyOptimisticRow(row: TicketRow, updates: TicketUpdates): TicketRow {
  const next = { ...row };
  const u = updates;
  if (u.title !== undefined) next.title = u.title;
  if (u.description !== undefined) next.description = u.description;
  if (u.status !== undefined) next.status = u.status;
  if (u.priority !== undefined) next.priority = u.priority;
  if (u.category !== undefined) next.category_id = u.category === 'none' ? null : u.category ?? null;
  if (u.requesterId !== undefined) next.requester_id = u.requesterId || null;
  if (u.notes !== undefined) next.notes = u.notes ?? null;
  if (u.solution !== undefined) next.solution = u.solution ?? null;
  if (u.assigned_to !== undefined) next.assigned_to = u.assigned_to || null;
  if (u.company_id !== undefined) next.company_id = u.company_id || null;
  return next;
}

// Query keys for React Query
export const ticketKeys = {
  all: ['tickets'] as const,
  lists: () => [...ticketKeys.all, 'list'] as const,
  list: (filters: UseTicketsOptions) => [...ticketKeys.lists(), filters] as const,
  details: () => [...ticketKeys.all, 'detail'] as const,
  detail: (id: string) => [...ticketKeys.details(), id] as const,
};

// M9: shared add/update/delete mutation builders — extracted so
// useTicketMutations() (detail/form-only consumers like TicketDetail and
// TicketForm) can reuse the exact same mutation logic (optimistic updates,
// cache reconciliation, invalidation) WITHOUT also mounting the list useQuery
// below. Behaviour for useTickets() itself is unchanged: it just calls these
// builders instead of inlining the options.
export function buildAddTicketMutationOptions(queryClient: QueryClient) {
  return {
    mutationFn: async (ticket: NewTicket & { customFields?: CustomFieldInput[] }) => {
      const { customFields, templateId, assigned_to, company_id, submission, selfService, ...ticketData } = ticket;
      const validation = ticketInsertSchema.safeParse(ticketData);
      if (!validation.success) {
        const errorMsg = getValidationError(validation.error);
        throw new Error(errorMsg || 'Ogiltiga ärendeuppgifter');
      }

      const data = await api.createTicket({
        self_service: selfService,
        title: validation.data.title,
        description: validation.data.description,
        status: validation.data.status,
        priority: validation.data.priority,
        // "none" means no category
        category_id: validation.data.category === 'none' ? null : (validation.data.category || null),
        requester_id: validation.data.requesterId || null,
        notes: validation.data.notes || null,
        solution: validation.data.solution || null,
        customFields: customFields,
        template_id: templateId || null,
        assigned_to: assigned_to || null,
        company_id: company_id || null,
      }, submission);

      if (data.warnings) {
        data.warnings.forEach((w: string) => toast.warning(w));
      }

      return mapTicketRow(data);
    },
    onSuccess: (created: Ticket) => {
      void invalidateTicketDerived(queryClient, created.id);
    },
    onError: (error: Error) => {
      toast.error(ticketWriteErrorMessage(error, 'Kunde inte skapa ärendet'));
    },
  };
}

export function buildUpdateTicketMutationOptions(queryClient: QueryClient) {
  return {
    mutationFn: async ({ id, updates, customFields }: { id: string; updates: TicketUpdates; customFields?: CustomFieldInput[] }) => {
      const validation = ticketUpdateSchema.safeParse(updates);
      if (!validation.success) {
        const errorMsg = getValidationError(validation.error);
        throw new Error(errorMsg || 'Ogiltiga ärendeuppgifter');
      }

      const validated = validation.data;
      const updateData: Partial<TicketRow> = {};

      if (validated.title !== undefined) updateData.title = validated.title;
      if (validated.description !== undefined) updateData.description = validated.description;
      if (validated.status !== undefined) updateData.status = validated.status;
      if (validated.priority !== undefined) updateData.priority = validated.priority;
      // Handle "none" as "no category"
      if (validated.category !== undefined) updateData.category_id = validated.category === 'none' ? null : validated.category;
      if (validated.requesterId !== undefined) updateData.requester_id = validated.requesterId || null;
      if (validated.notes !== undefined) updateData.notes = validated.notes || null;
      if (validated.solution !== undefined) updateData.solution = validated.solution || null;
      if (updates.assignedTo !== undefined) updateData.assigned_to = updates.assignedTo || null;
      if (updates.assigned_to !== undefined) updateData.assigned_to = updates.assigned_to || null;
      if (updates.company_id !== undefined) updateData.company_id = updates.company_id || null;

      // Single round-trip: the PUT response IS the fresh ticket row.
      // We deliberately no longer follow with a second GET /tickets/:id — that
      // doubled latency on slow links (VPN/5G) for every status/category/solution
      // change, since the detail page then also had to wait for a third refetch.
      const updated = await api.updateTicket(id, { ...updateData, customFields: customFields || undefined }, updates.submission);

      if (updated?.warnings) {
        updated.warnings.forEach((w: string) => toast.warning(w));
      }

      return { id, updated };
    },
    onMutate: async ({ id, updates }: { id: string; updates: TicketUpdates }) => {
      // Cancel outgoing refetches för alla list-instanser och denna tickets detail.
      await queryClient.cancelQueries({ queryKey: ticketKeys.lists() });
      await queryClient.cancelQueries({ queryKey: ticketKeys.detail(id) });

      // Snapshot ALLA monterade list-cacher för rollback (inte bara den stängda nyckeln)
      const previousLists = queryClient.getQueriesData<unknown>({ queryKey: ticketKeys.lists() });
      const previousDetail = queryClient.getQueryData<TicketRow>(ticketKeys.detail(id));

      // Optimistisk list-uppdatering på ALLA monterade list-instanser (alla filtersvyer)
      queryClient.setQueriesData<TicketListData>(
        { queryKey: ticketKeys.lists() },
        (old) => {
          if (!old) return old;
          return {
            ...old,
            tickets: old.tickets.map((t) => {
              if (t.id === id) {
                return {
                  ...t,
                  ...updates,
                  // Hantera category "none" → ingen kategori
                  category: updates.category === 'none' ? undefined : (updates.category !== undefined ? updates.category : t.category),
                };
              }
              return t;
            }),
          };
        }
      );

      // Optimistisk detail-uppdatering — TicketDetail läser från denna query,
      // utan detta såg användaren INGEN förändring förrän hela nätverksanropet var klart.
      queryClient.setQueryData<TicketRow | undefined>(ticketKeys.detail(id), (old) =>
        old ? applyOptimisticRow(old, updates) : old
      );

      return { previousLists, previousDetail, id };
    },
    onError: (error: Error, _variables: unknown, context: { previousLists?: [readonly unknown[], unknown][]; previousDetail?: TicketRow; id?: string } | undefined) => {
      // Återställ ALLA list-cacher och detail-cachen vid fel
      if (context?.previousLists) {
        for (const [queryKey, data] of context.previousLists) {
          queryClient.setQueryData(queryKey, data);
        }
      }
      if (context?.id && context?.previousDetail !== undefined) {
        queryClient.setQueryData(ticketKeys.detail(context.id), context.previousDetail);
      }
      toast.error(ticketWriteErrorMessage(error, 'Kunde inte uppdatera ärendet'));
    },
    onSuccess: ({ id, updated }: { id: string; updated: TicketRow }) => {
      // Seed the detail cache with the authoritative row from the PUT response,
      // preserving field_values (the PUT response omits them). This reconciles
      // the optimistic state WITHOUT another network round-trip.
      //
      // OBS: seeda BARA om detail-cachen redan finns (`old`). Annars (t.ex. en
      // status-ändring gjord från listan på ett ärende vars detaljvy aldrig
      // öppnats) skulle vi skapa en post utan field_values och markera den färsk
      // → templated ärende visar rå markdown i stället för fältblocket tills
      // staleTime går ut. Saknas cachen: rör den inte — detaljmonteringen gör en
      // färsk GET (som inkluderar field_values).
      queryClient.setQueryData<TicketRow>(ticketKeys.detail(id), (old) =>
        old
          ? {
              ...old,
              ...updated,
              field_values: old.field_values ?? updated.field_values ?? [],
            }
          : old,
      );
    },
    onSettled: (_data: { id: string; updated: TicketRow } | undefined, _error: unknown, { id }: { id: string }) => {
      // Mark every ticket-derived view stale (lists, detail, queue, counters,
      // dashboard, reports) so they converge. Default refetchType only
      // refetches *active* queries immediately — inactive ones refetch lazily
      // on next mount, so this doesn't spam the network on a slow link. The
      // optimistic update already gave instant UX.
      void invalidateTicketDerived(queryClient, id);
    },
  };
}

export function buildDeleteTicketMutationOptions(queryClient: QueryClient) {
  return {
    mutationFn: async (id: string) => {
      await api.deleteTicket(id);
      return id;
    },
    onSuccess: (id: string) => {
      // L10: drop the now-stale detail cache too — otherwise navigating back
      // (e.g. browser back button) to a deleted ticket's URL still renders it
      // from cache until gcTime expires instead of showing "not found".
      queryClient.removeQueries({ queryKey: ticketKeys.detail(id) });
      void invalidateTicketDerived(queryClient, id);
    },
    onError: (error: Error) => {
      if (import.meta.env.DEV) console.error('Error deleting ticket:', error);
      toast.error(ticketWriteErrorMessage(error, 'Kunde inte ta bort ärendet'));
    },
  };
}

export const useTickets = (options?: UseTicketsOptions, enabled = true) => {
  const queryClient = useQueryClient();

  // Build query string
  const buildQueryString = useCallback((opts?: UseTicketsOptions) => {
    if (!opts) return '';
    const params = new URLSearchParams();
    if (opts.page) params.append('page', String(opts.page));
    if (opts.limit) params.append('limit', String(opts.limit));
    if (opts.status) params.append('status', opts.status);
    if (opts.priority && opts.priority !== 'all') params.append('priority', opts.priority);
    if (opts.category && opts.category !== 'all') params.append('category', opts.category);
    if (opts.search) params.append('search', opts.search);
    if (opts.dateFrom) params.append('dateFrom', opts.dateFrom);
    if (opts.dateTo) params.append('dateTo', opts.dateTo);
    if (opts.dateField && opts.dateField !== 'created_at') params.append('dateField', opts.dateField);
    if (opts.checklist) params.append('checklist', opts.checklist);
    if (opts.sortBy) params.append('sortBy', opts.sortBy);
    if (opts.sortDir) params.append('sortDir', opts.sortDir);
    if (opts.company_id && opts.company_id !== 'all') params.append('company_id', opts.company_id);
    if (opts.assigned_to && opts.assigned_to !== 'all') params.append('assigned_to', opts.assigned_to);
    if (opts.requester_id && opts.requester_id !== 'all') params.append('requester_id', opts.requester_id);
    return params.toString() ? `?${params.toString()}` : '';
  }, []);

  // Fetch tickets with React Query (with caching for performance)
  const { data: queryData, isLoading, isError } = useQuery<TicketListData>({
    queryKey: ticketKeys.list(options || {}),
    enabled,
    staleTime: 1000 * 60 * 2, // Consider data fresh for 2 minutes
    gcTime: 1000 * 60 * 5, // Keep in cache for 5 minutes (formerly cacheTime)
    queryFn: async () => {
      const queryString = buildQueryString(options);
      const response = await api.getTickets(queryString);

      // Check response format
      if (Array.isArray(response)) {
        // Legacy format (no pagination)
        const mapped: Ticket[] = response.map(mapTicketRow);
        return { tickets: mapped, pagination: null };
      } else {
        // Paginated format
        const mapped: Ticket[] = response.data.map(mapTicketRow);
        return { tickets: mapped, pagination: response.pagination };
      }
    },
  });

  const tickets = useMemo(() => queryData?.tickets ?? [], [queryData?.tickets]);
  const pagination = queryData?.pagination || null;

  // Add ticket mutation — logic lives in buildAddTicketMutationOptions()
  // above (shared with useTicketMutations()).
  const addTicketMutation = useMutation(buildAddTicketMutationOptions(queryClient));

  // Update ticket mutation — logic lives in buildUpdateTicketMutationOptions()
  // above so useTicketMutations() (TicketDetail) can share it without the list
  // useQuery this hook also mounts.
  const updateTicketMutation = useMutation(buildUpdateTicketMutationOptions(queryClient));

  // Bulk update tickets mutation
  const bulkUpdateMutation = useMutation({
    mutationFn: async ({ ids, updates }: { ids: string[]; updates: BulkTicketUpdates }) => {
      return await api.bulkUpdateTickets(ids, updates);
    },
    onSuccess: () => {
      // M8: invalidating ticketKeys.all also covers any already-open detail
      // page for a bulk-updated ticket (previously stale until staleTime).
      void invalidateTicketDerived(queryClient);
    },
    onError: (error: Error) => {
      toast.error(ticketWriteErrorMessage(error, 'Kunde inte uppdatera ärendena'));
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      return await api.bulkDeleteTickets(ids);
    },
    onSuccess: (_data, ids) => {
      ids.forEach((id) => {
        queryClient.removeQueries({ queryKey: ticketKeys.detail(id) });
      });
      void invalidateTicketDerived(queryClient);
    },
    onError: (error: Error) => {
      toast.error(ticketWriteErrorMessage(error, 'Kunde inte radera ärendena'));
    },
  });

  // Delete ticket mutation — logic lives in buildDeleteTicketMutationOptions()
  // above (shared with useTicketMutations()).
  const deleteTicketMutation = useMutation(buildDeleteTicketMutationOptions(queryClient));

  const addTicket = useCallback(
    async (ticket: NewTicket, customFields?: CustomFieldInput[]) => {
      // Let the mutation handle errors (it shows toast on error)
      // Don't silently swallow errors by returning null
      return await addTicketMutation.mutateAsync({ ...ticket, customFields });
    },
    [addTicketMutation]
  );

  const updateTicket = useCallback(
    async (id: string, updates: TicketUpdates, customFields?: CustomFieldInput[]) => {
      await updateTicketMutation.mutateAsync({ id, updates, customFields });
    },
    [updateTicketMutation]
  );

  const deleteTicket = useCallback(
    async (id: string) => {
      await deleteTicketMutation.mutateAsync(id);
    },
    [deleteTicketMutation]
  );

  const bulkUpdateTickets = useCallback(
    async (ids: string[], updates: BulkTicketUpdates) => {
      return await bulkUpdateMutation.mutateAsync({ ids, updates });
    },
    [bulkUpdateMutation]
  );

  const bulkDeleteTickets = useCallback(
    async (ids: string[]) => {
      return await bulkDeleteMutation.mutateAsync(ids);
    },
    [bulkDeleteMutation]
  );

  const refetch = useCallback(() => {
    void invalidateTicketDerived(queryClient);
  }, [queryClient]);

  return {
    tickets,
    pagination,
    isLoading,
    isError,
    addTicket,
    updateTicket,
    deleteTicket,
    bulkUpdateTickets,
    bulkDeleteTickets,
    refetch,
  };
};
