// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TicketForm from './TicketForm';
import { toast } from 'sonner';
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'test-user' } }) }));

// In-memory ersättare för IndexedDB: samma kontrakt som src/lib/ticketDraft.ts, men utan webbläsaren.
const store = vi.hoisted(() => ({ records: new Map<string, { value: unknown; baseVersion?: string | null }>() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
const spies = vi.hoisted(() => ({ write: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/ticketDraft', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ticketDraft')>(),
  readTicketDraftRecord: async (key: string) => store.records.get(key) ?? null,
  writeTicketDraft: async (key: string, value: unknown, baseVersion?: string | null) => { spies.write(key); store.records.set(key, { value, baseVersion: baseVersion ?? null }); },
  deleteTicketDraft: async (key: string) => { spies.remove(key); store.records.delete(key); },
}));

const mocks = vi.hoisted(() => ({
  noop: vi.fn(),
  addTicket: vi.fn(),
  updateTicket: vi.fn(),
  empty: [] as never[],
  getTicket: vi.fn(),
  ticket: { id: 't1', title: 'Skrivaren', description: 'Enkel text', notes: 'Egen anteckning', solution: 'Byt toner', status: 'open', priority: 'medium',
    requester_id: 'c1', template_id: null, created_at: '2026-09-08T10:00:00Z', updated_at: '2026-09-08T10:00:00Z' },
}));
vi.mock('@/lib/api', () => ({ api: { getTicket: mocks.getTicket, getTemplate: mocks.noop } }));
vi.mock('@/hooks/useTicketMutations', () => ({ useTicketMutations: () => ({ addTicket: mocks.addTicket, updateTicket: mocks.updateTicket }) }));
vi.mock('@/hooks/useUsers', () => ({ useUsers: () => ({ users: mocks.empty }) }));
vi.mock('@/hooks/useSystemUsers', () => ({ useSystemUsers: () => ({ users: mocks.empty }) }));
vi.mock('@/hooks/useCompanies', () => ({ useCompanies: () => ({ companies: mocks.empty }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: mocks.empty, addCategory: mocks.noop }) }));
vi.mock('@/hooks/useTemplates', () => ({ useTemplates: () => ({ templates: mocks.empty }) }));
vi.mock('@/hooks/useTicketAttachments', () => ({ useTicketAttachments: () => ({ attachments: mocks.empty }) }));
vi.mock('@/hooks/useTicketChecklists', () => ({ useTicketChecklists: () => ({ items: mocks.empty }) }));
vi.mock('@/hooks/useChecklistTemplates', () => ({ useChecklistTemplates: () => ({ templates: mocks.empty, fetchTemplates: mocks.noop }) }));
// Beställarvalet ersätts av en knapp så att ett klonat ärende kan skickas utan Radix-kombobox.
vi.mock('@/components/UserCombobox', () => ({ UserCombobox: ({ onValueChange }: { onValueChange: (id: string) => void }) => (
  <button type="button" onClick={() => onValueChange('c1')}>Välj beställare</button>
) }));
vi.mock('@/components/CategoryCombobox', () => ({ CategoryCombobox: () => null }));
vi.mock('@/components/TemplateCombobox', () => ({ TemplateCombobox: () => null }));
vi.mock('@/components/ui/rich-text-editor', () => ({ RichTextEditor: () => null }));

const BASE = '2026-09-08T10:00:00Z';
const OTHER_BASE = '2026-09-09T08:30:00Z';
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

// Fångar routerns navigate så att ett test kan byta route-parameter utan att formuläret avmonteras av testet.
const router = { navigate: null as null | ReturnType<typeof useNavigate> };
const NavigateProbe = () => { router.navigate = useNavigate(); return null; };
let client: QueryClient;
const renderAt = (url: string, entries: Array<string | { pathname: string; state: unknown }> = [url]) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <NavigateProbe />
        <Routes>
          <Route path="/tickets" element={<p>Ärendelista</p>} />
          <Route path="/tickets/new" element={<TicketForm />} />
          <Route path="/tickets/:id/edit" element={<TicketForm />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const title = () => screen.findByLabelText(/^Titel/) as Promise<HTMLInputElement>;
const NOTICE = 'Ett sparat utkast har återställts.';
const OLD_NOTICE = 'Det finns ett sparat utkast från innan ärendet ändrades.';
const settle = () => new Promise(resolve => setTimeout(resolve, 80));

describe('TicketForm utkast vid redigering: serverversionen avgör, ingenting raderas tyst', () => {
  it('samma serverversion: återställer utkastet och visar notis med "Släng utkastet"', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Utkasttitel'), baseVersion: BASE });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Utkasttitel');
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    expect(screen.getByRole('button', { name: 'Släng utkastet' })).toBeInTheDocument();
    expect(screen.queryByText(OLD_NOTICE)).toBeNull();
  });

  it.each([
    ['annan serverversion', { baseVersion: OTHER_BASE }],
    ['saknad serverversion', {}],
  ])('%s: visar serverns värden, raderar och skriver ingenting och ber användaren välja', async (_name, meta) => {
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), ...meta });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Skrivaren');
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByRole('button', { name: 'Återställ utkastet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Släng utkastet' })).toBeInTheDocument();
    await settle();
    expect(spies.remove).not.toHaveBeenCalled();
    expect(spies.write).not.toHaveBeenCalled();
    expect((store.records.get(EDIT_KEY)!.value as ReturnType<typeof draftOf>).formData.title).toBe('Gammalt utkast');
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
  });

  it('"Återställ utkastet" tillämpar utkastet, visar den vanliga notisen, flyttar fokus till titeln och meddelar', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), baseVersion: OTHER_BASE });
    renderAt('/tickets/t1/edit');
    await title();
    fireEvent.click(screen.getByRole('button', { name: 'Återställ utkastet' }));
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Gammalt utkast'));
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    expect(screen.queryByText(OLD_NOTICE)).toBeNull();
    expect(screen.getByLabelText(/^Titel/)).toHaveFocus();
    expect(toast.success).toHaveBeenCalledWith('Utkastet återställdes');
  });

  it('"Släng utkastet" på ett väntande utkast raderar det och lämnar serverns värden', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), baseVersion: OTHER_BASE });
    renderAt('/tickets/t1/edit');
    await title();
    fireEvent.click(screen.getByRole('button', { name: 'Släng utkastet' }));
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(false));
    expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Skrivaren');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByLabelText(/^Titel/)).toHaveFocus();
    expect(toast.success).toHaveBeenCalledWith('Utkastet slängdes');
    await settle();
    expect(store.records.has(EDIT_KEY)).toBe(false);
  });

  it('börjar användaren skriva utan att välja ersätts det gamla utkastet, med serverversionen som bas', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), baseVersion: OTHER_BASE });
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'Nytt arbete' } });
    await waitFor(() => expect((store.records.get(EDIT_KEY)!.value as ReturnType<typeof draftOf>).formData.title).toBe('Nytt arbete'));
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);
    await waitFor(() => expect(screen.queryByText(OLD_NOTICE)).toBeNull());
  });

  it('"Släng utkastet" på ett återställt utkast rensar det, fyller formuläret från servern och flyttar fokus', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Utkasttitel'), baseVersion: BASE });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Utkasttitel');
    fireEvent.click(screen.getByRole('button', { name: 'Släng utkastet' }));
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Skrivaren'));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByLabelText(/^Titel/)).toHaveFocus();
    expect(toast.success).toHaveBeenCalledWith('Utkastet slängdes');
    expect(store.records.has(EDIT_KEY)).toBe(false);
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    await settle();
    expect(store.records.has(EDIT_KEY)).toBe(false);
  });

  it('utkast som skrivs vid redigering får ärendets updated_at som bas', async () => {
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'Ändrad rubrik' } });
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);
  });

  it('statusytan finns alltid i DOM:en (tom när inget utkast berörs) så att notiser läses upp', async () => {
    renderAt('/tickets/t1/edit');
    await title();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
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

describe('TicketForm utkast på nytt ärende och klon', () => {
  it('nytt ärende: återställer alltid, och "Släng utkastet" tömmer formuläret, flyttar fokus och meddelar', async () => {
    store.records.set(NEW_KEY, { value: draftOf('Halvskrivet') });
    renderAt('/tickets/new');
    expect((await title()).value).toBe('Halvskrivet');
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    fireEvent.click(screen.getByRole('button', { name: 'Släng utkastet' }));
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe(''));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByLabelText(/^Titel/)).toHaveFocus();
    expect(toast.success).toHaveBeenCalledWith('Utkastet slängdes');
    expect(store.records.has(NEW_KEY)).toBe(false);
    await settle();
    expect(store.records.has(NEW_KEY)).toBe(false);
  });

  it('klon: visar ingen utkastnotis, behåller de klonade värdena och rör inte det befintliga utkastet', async () => {
    const draft = draftOf('Halvskrivet');
    store.records.set(NEW_KEY, { value: draft });
    renderAt('/tickets/new', [{ pathname: '/tickets/new', state: { cloneData: { title: 'Klonad rubrik', description: '<p>Klon</p>', priority: 'high', category: 'none' } } }]);
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Klonad rubrik'));
    await settle();
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByText(OLD_NOTICE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Släng utkastet' })).toBeNull();
    expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Klonad rubrik');
    expect(store.records.get(NEW_KEY)!.value).toBe(draft);
    expect(spies.write).not.toHaveBeenCalled();
    expect(spies.remove).not.toHaveBeenCalled();
  });

  it('klon: att skicka det klonade ärendet raderar inte användarens utkast för nytt ärende', async () => {
    const draft = draftOf('Halvskrivet');
    store.records.set(NEW_KEY, { value: draft });
    mocks.addTicket.mockResolvedValue({ id: 'n1' });
    renderAt('/tickets/new', [{ pathname: '/tickets/new', state: { cloneData: { title: 'Klonad rubrik', description: '<p>Klon</p>', priority: 'high', category: 'none' } } }]);
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Klonad rubrik'));
    fireEvent.click(screen.getByRole('button', { name: 'Välj beställare' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skapa ärende' }));
    await waitFor(() => expect(mocks.addTicket).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Ärendet skapades'));
    await settle();
    expect(spies.remove).not.toHaveBeenCalled();
    expect(spies.write).not.toHaveBeenCalled();
    expect(store.records.get(NEW_KEY)!.value).toBe(draft);
  });

  it('klon → vanligt nytt ärende i samma route-element: de klonade värdena skrivs aldrig över utkastet, som återställs', async () => {
    store.records.set(NEW_KEY, { value: draftOf('Halvskrivet') });
    renderAt('/tickets/new', [{ pathname: '/tickets/new', state: { cloneData: { title: 'Klonad rubrik', description: '<p>Klon</p>', priority: 'high', category: 'none' } } }]);
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Klonad rubrik'));
    await act(async () => { await router.navigate!('/tickets/new'); });
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Halvskrivet'));
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    await settle();
    expect(draftTitle(NEW_KEY)).toBe('Halvskrivet');
    expect(spies.remove).not.toHaveBeenCalled();
  });
});

const NEWER_BASE = '2026-09-10T12:00:00Z';
const CONFLICT = 'Ärendet har ändrats av någon annan sedan du började redigera.';
const draftTitle = (key: string) => (store.records.get(key)!.value as ReturnType<typeof draftOf>).formData.title;
/** En kollega sparar ärendet; formulärets query hämtas om via en riktig invalidering (som useCompanies gör). */
const colleagueSaves = async (changes: Partial<typeof mocks.ticket>) => {
  mocks.getTicket.mockResolvedValue({ ...mocks.ticket, ...changes, updated_at: NEWER_BASE });
  await act(() => client.invalidateQueries({ queryKey: ['tickets'] }));
};

describe('TicketForm: serverns ärende ändras medan formuläret är öppet', () => {
  it('orört formulär följer servern, blir inte osparat, skriver inget och behåller notisen om väntande utkast', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), baseVersion: OTHER_BASE });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Skrivaren');
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);

    await colleagueSaves({ title: 'Kollegans rubrik', solution: 'Ny lösning' });
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Kollegans rubrik'));
    await settle();
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    expect(spies.write).not.toHaveBeenCalled();
    expect(spies.remove).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.getByRole('status')).not.toHaveTextContent(CONFLICT);
    expect(screen.getByRole('button', { name: 'Återställ utkastet' })).toBeInTheDocument();
    expect(draftTitle(EDIT_KEY)).toBe('Gammalt utkast');
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(OTHER_BASE);
  });

  it('orört formulär utan utkast: ingen post skapas när servern ändras', async () => {
    renderAt('/tickets/t1/edit');
    await title();
    await colleagueSaves({ priority: 'high', title: 'Kollegans rubrik' });
    await waitFor(() => expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Kollegans rubrik'));
    await settle();
    expect(spies.write).not.toHaveBeenCalled();
    expect(store.records.size).toBe(0);
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('osparade ändringar behålls, notis visas, utkastets bas står kvar och nästa öppning ber användaren välja', async () => {
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'Mitt arbete' } });
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);

    await colleagueSaves({ title: 'Kollegans rubrik', solution: 'Ny lösning' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CONFLICT));
    expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Mitt arbete');
    expect(screen.getByText('Osparade ändringar')).toBeInTheDocument();
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);

    fireEvent.change(screen.getByLabelText(/^Titel/), { target: { value: 'Mitt arbete 2' } });
    await waitFor(() => expect(draftTitle(EDIT_KEY)).toBe('Mitt arbete 2'));
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);
    expect(screen.getByRole('status')).toHaveTextContent(CONFLICT);

    cleanup();
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Kollegans rubrik');
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(draftTitle(EDIT_KEY)).toBe('Mitt arbete 2');
  });
  it('egen sparning som misslyckas (optimistisk uppdatering + återställning) ger ingen notis och behåller ändringarna', async () => {
    const key = ['tickets', 'detail', 't1'];
    mocks.updateTicket.mockImplementation(async () => {
      const previous = client.getQueryData(key);
      client.setQueryData(key, { ...mocks.ticket, title: 'Mitt arbete' });
      await new Promise(resolve => setTimeout(resolve, 20));
      client.setQueryData(key, previous);
      throw new Error('500');
    });
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'Mitt arbete' } });
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.updateTicket).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Spara ändringar' })).not.toBeDisabled());
    await settle();
    expect((screen.getByLabelText(/^Titel/) as HTMLInputElement).value).toBe('Mitt arbete');
    expect(screen.getByRole('status')).not.toHaveTextContent(CONFLICT);
    expect(screen.getByText('Osparade ändringar')).toBeInTheDocument();
    expect(draftTitle(EDIT_KEY)).toBe('Mitt arbete');
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);
  });
});

describe('TicketForm: byte av ärende i samma route-element', () => {
  it('A:s formulär skrivs aldrig under B:s nyckel och B:s utkast avgörs på nytt', async () => {
    const B_KEY = 'user:test-user:ticket:t2';
    store.records.set(B_KEY, { value: draftOf('B-utkast'), baseVersion: OTHER_BASE });
    let resolveB!: (row: unknown) => void;
    mocks.getTicket.mockImplementation((ticketId: string) => ticketId === 't2'
      ? new Promise(resolve => { resolveB = resolve; })
      : Promise.resolve(mocks.ticket));
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'A-ändring' } });
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));

    await act(async () => { await router.navigate!('/tickets/t2/edit'); });
    await settle();
    expect(spies.write).not.toHaveBeenCalledWith(B_KEY);
    expect(draftTitle(B_KEY)).toBe('B-utkast');

    await act(async () => { resolveB({ ...mocks.ticket, id: 't2', title: 'Nätverket' }); });
    expect((await title()).value).toBe('Nätverket');
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    await settle();
    expect(spies.write).not.toHaveBeenCalledWith(B_KEY);
    expect(draftTitle(B_KEY)).toBe('B-utkast');
    expect(draftTitle(EDIT_KEY)).toBe('A-ändring');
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
