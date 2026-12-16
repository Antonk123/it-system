// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useTicketMutations } from './useTicketMutations';
import { ticketKeys } from './useTickets';

const api = vi.hoisted(() => ({ updateTicket: vi.fn(), createTicket: vi.fn(), deleteTicket: vi.fn() }));
vi.mock('@/lib/api', () => ({ api }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

afterEach(cleanup);

const row = { id: 't1', title: 'Skrivare', status: 'open', priority: 'medium', requester_id: 'c1', updated_at: '2026-09-08T10:00:00Z' };

describe('useTicketMutations.updateTicket', () => {
  it('löser sig med raden PUT-svaret gav, inte med det som ligger i detalj-cachen', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(ticketKeys.detail('t1'), row);
    const putRow = { ...row, title: 'Ny rubrik', updated_at: '2026-09-10T13:00:00Z' };
    api.updateTicket.mockImplementation(async () => {
      // Något annat skriver i cachen medan PUT pågår; svaret ska ändå vara PUT-raden.
      client.setQueryData(ticketKeys.detail('t1'), { ...row, updated_at: '2026-09-10T12:00:00Z' });
      return putRow;
    });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useTicketMutations(), { wrapper });
    let resolved: unknown;
    await act(async () => { resolved = await result.current.updateTicket('t1', { title: 'Ny rubrik' }); });
    expect(resolved).toBe(putRow);
  });
});
