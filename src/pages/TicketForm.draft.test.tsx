// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TicketForm from './TicketForm';
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'test-user' } }) }));

// In-memory ersättare för IndexedDB: samma kontrakt som src/lib/ticketDraft.ts, men utan webbläsaren.
const store = vi.hoisted(() => ({ records: new Map<string, { value: unknown; savedAt?: number }>() }));
const spies = vi.hoisted(() => ({ write: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/ticketDraft', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ticketDraft')>(),
  readTicketDraft: async (key: string) => store.records.get(key)?.value ?? null,
  readTicketDraftRecord: async (key: string) => store.records.get(key) ?? null,
  writeTicketDraft: async (key: string, value: unknown) => { spies.write(key); store.records.set(key, { value, savedAt: Date.now() }); },
  deleteTicketDraft: async (key: string) => { spies.remove(key); store.records.delete(key); },
}));

const mocks = vi.hoisted(() => ({
  noop: vi.fn(),
  empty: [] as never[],
  getTicket: vi.fn(),
  ticket: { id: 't1', title: 'Skrivaren', description: 'Enkel text', notes: 'Egen anteckning', solution: 'Byt toner', status: 'open', priority: 'medium',
    requester_id: 'c1', template_id: null, created_at: '2026-09-08T10:00:00Z', updated_at: '2026-09-08T10:00:00Z' },
}));
vi.mock('@/lib/api', () => ({ api: { getTicket: mocks.getTicket, getTemplate: mocks.noop } }));
vi.mock('@/hooks/useTicketMutations', () => ({ useTicketMutations: () => ({ addTicket: mocks.noop, updateTicket: mocks.noop }) }));
vi.mock('@/hooks/useUsers', () => ({ useUsers: () => ({ users: mocks.empty }) }));
vi.mock('@/hooks/useSystemUsers', () => ({ useSystemUsers: () => ({ users: mocks.empty }) }));
vi.mock('@/hooks/useCompanies', () => ({ useCompanies: () => ({ companies: mocks.empty }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: mocks.empty, addCategory: mocks.noop }) }));
vi.mock('@/hooks/useTemplates', () => ({ useTemplates: () => ({ templates: mocks.empty }) }));
vi.mock('@/hooks/useTicketAttachments', () => ({ useTicketAttachments: () => ({ attachments: mocks.empty }) }));
vi.mock('@/hooks/useTicketChecklists', () => ({ useTicketChecklists: () => ({ items: mocks.empty }) }));
vi.mock('@/hooks/useChecklistTemplates', () => ({ useChecklistTemplates: () => ({ templates: mocks.empty, fetchTemplates: mocks.noop }) }));
vi.mock('@/components/UserCombobox', () => ({ UserCombobox: () => null }));
vi.mock('@/components/CategoryCombobox', () => ({ CategoryCombobox: () => null }));
vi.mock('@/components/TemplateCombobox', () => ({ TemplateCombobox: () => null }));
vi.mock('@/components/ui/rich-text-editor', () => ({ RichTextEditor: () => null }));

const SERVER_TIME = Date.parse('2026-09-08T10:00:00Z');
const HOUR = 60 * 60 * 1000;
const EDIT_KEY = 'user:test-user:ticket:t1';
const NEW_KEY = 'user:test-user:ticket:new';
const draftOf = (title: string) => ({
  submissionKey: '3f1c1f7e-5f0e-4b8a-9d1e-0a3f6a2b9c11',
  formData: { title, description: '<p>Utkast</p>', priority: 'medium', category: 'none', requesterId: 'c1', status: 'open', notes: '', solution: '', assigned_to: '', company_id: '' },
  images: [], customFieldValues: [], selectedTemplate: null, pendingFiles: [], pendingChecklistItems: [], failedUploads: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  store.records.clear();
  mocks.getTicket.mockResolvedValue(mocks.ticket);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderAt = (url: string, entries: string[] = [url]) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={entries} initialIndex={entries.indexOf(url)}>
      <Routes>
        <Route path="/tickets" element={<p>Ärendelista</p>} />
        <Route path="/tickets/new" element={<TicketForm />} />
        <Route path="/tickets/:id/edit" element={<TicketForm />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const title = () => screen.findByLabelText(/^Titel/) as Promise<HTMLInputElement>;
const NOTICE = 'Ett sparat utkast har återställts.';

describe('TicketForm utkast: återställning mot serverns version', () => {
  it('återställer ett utkast som är nyare än ärendets updated_at och visar en synlig notis', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Utkasttitel'), savedAt: SERVER_TIME + HOUR });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Utkasttitel');
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    expect(screen.getByRole('button', { name: 'Släng utkastet' })).toBeInTheDocument();
  });

  it('kastar ett utkast som är äldre än ärendets updated_at och visar serverns värden', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), savedAt: SERVER_TIME - HOUR });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Skrivaren');
    expect(screen.queryByText(NOTICE)).toBeNull();
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(false));
  });

  it('ett utkast utan sparad tidpunkt räknas som föråldrat vid redigering', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Utkast utan tid') });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Skrivaren');
    expect(screen.queryByText(NOTICE)).toBeNull();
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(false));
  });

  it('"Släng utkastet" rensar utkastet och fyller formuläret från servern (redigering)', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Utkasttitel'), savedAt: SERVER_TIME + HOUR });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Utkasttitel');
    fireEvent.click(screen.getByRole('button', { name: 'Släng utkastet' }));
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Skrivaren'));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(store.records.has(EDIT_KEY)).toBe(false);
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(store.records.has(EDIT_KEY)).toBe(false);
  });

  it('"Släng utkastet" tömmer formuläret på ett nytt ärende', async () => {
    store.records.set(NEW_KEY, { value: draftOf('Halvskrivet'), savedAt: Date.now() });
    renderAt('/tickets/new');
    expect((await title()).value).toBe('Halvskrivet');
    fireEvent.click(screen.getByRole('button', { name: 'Släng utkastet' }));
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe(''));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(store.records.has(NEW_KEY)).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(store.records.has(NEW_KEY)).toBe(false);
  });

  it('bekräftad "Lämna sidan" rensar utkastet; "Behåll innehållet" behåller det', async () => {
    renderAt('/tickets/t1/edit', ['/tickets', '/tickets/t1/edit']);
    fireEvent.change(await title(), { target: { value: 'Ändrad rubrik' } });
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /Tillbaka/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Behåll innehållet' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(store.records.has(EDIT_KEY)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Tillbaka/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lämna sidan' }));
    expect(await screen.findByText('Ärendelista')).toBeInTheDocument();
    expect(store.records.has(EDIT_KEY)).toBe(false);
  });
});

describe('TicketForm: oförändrat ärende är inte "osparat"', () => {
  it('ett ärende med ren text i beskrivning, anteckning och lösning är inte smutsigt och skriver inget utkast', async () => {
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Skrivaren');
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    expect(spies.write).not.toHaveBeenCalled();
    expect(store.records.size).toBe(0);
  });

  it('en verklig ändring markeras fortfarande som osparad', async () => {
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'Annan rubrik' } });
    expect(await screen.findByText('Osparade ändringar')).toBeInTheDocument();
  });
});
