// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useTicketDraft } from './useTicketDraft';

const store = vi.hoisted(() => ({ records: new Map<string, { value: unknown; baseVersion?: string | null }>(), write: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/ticketDraft', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ticketDraft')>(),
  readTicketDraftRecord: async (key: string) => store.records.get(key) ?? null,
  writeTicketDraft: async (key: string, value: unknown, baseVersion?: string | null) => { store.write(key, value, baseVersion); store.records.set(key, { value, baseVersion }); },
  deleteTicketDraft: async (key: string) => { store.remove(key); store.records.delete(key); },
}));

const draftOf = (title: string) => ({
  submissionKey: '3f1c1f7e-5f0e-4b8a-9d1e-0a3f6a2b9c11',
  formData: { title, description: '', priority: 'medium', category: 'none', requesterId: 'c1', status: 'open', notes: '', solution: '', assigned_to: '', company_id: '' },
  images: [], customFieldValues: [], selectedTemplate: null, pendingFiles: [], pendingChecklistItems: [], failedUploads: null,
});
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

beforeEach(() => { store.records.clear(); store.write.mockClear(); store.remove.mockClear(); });
afterEach(cleanup);

describe('useTicketDraft: ett väntande utkast ersätts bara av användarens egna ändringar', () => {
  it('formuläret är redan osparat när valet visas: inget skrivs och utkastet väntar kvar tills formuläret varit rent och ändras igen', async () => {
    store.records.set('k', { value: draftOf('Väntande'), baseVersion: 'A' });
    const { result, rerender } = renderHook(
      ({ value, dirty }: { value: ReturnType<typeof draftOf>; dirty: boolean }) => useTicketDraft('k', value, dirty, () => {}, { base: 'B' }),
      { initialProps: { value: draftOf('Server'), dirty: true } },
    );
    await waitFor(() => expect(result.current.pendingDraft).toBe(true));
    await settle();
    rerender({ value: draftOf('Server 2'), dirty: true });
    await settle();
    expect(store.write).not.toHaveBeenCalled();
    expect(result.current.pendingDraft).toBe(true);
    expect((store.records.get('k')!.value as ReturnType<typeof draftOf>).formData.title).toBe('Väntande');

    // Rent en gång, sedan en ny ändring: nu ersätts det väntande utkastet.
    rerender({ value: draftOf('Server'), dirty: false });
    await settle();
    expect(store.write).not.toHaveBeenCalled();
    rerender({ value: draftOf('Användarens ändring'), dirty: true });
    await waitFor(() => expect(store.write).toHaveBeenCalled());
    expect(result.current.pendingDraft).toBe(false);
    expect(store.records.get('k')!.baseVersion).toBe('B');
  });

  it('rent när valet visas och sedan en ändring: det väntande utkastet ersätts som förut', async () => {
    store.records.set('k', { value: draftOf('Väntande'), baseVersion: 'A' });
    const { result, rerender } = renderHook(
      ({ value, dirty }: { value: ReturnType<typeof draftOf>; dirty: boolean }) => useTicketDraft('k', value, dirty, () => {}, { base: 'B' }),
      { initialProps: { value: draftOf('Server'), dirty: false } },
    );
    await waitFor(() => expect(result.current.pendingDraft).toBe(true));
    await act(async () => { rerender({ value: draftOf('Användarens ändring'), dirty: true }); });
    await waitFor(() => expect(store.write).toHaveBeenCalled());
    expect(result.current.pendingDraft).toBe(false);
  });
});
