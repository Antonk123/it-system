// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TicketForm from './TicketForm';
import { toast } from 'sonner';
import { migrateContent } from '@/lib/contentMigration';
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'test-user' } }) }));

// In-memory ersättare för IndexedDB: samma kontrakt som src/lib/ticketDraft.ts, men utan webbläsaren.
// readDelay: hur länge läsningen dröjer (ms), så att läsning och hämtning kan landa i valfri ordning.
const store = vi.hoisted(() => ({ records: new Map<string, { value: unknown; baseVersion?: string | null }>(), readDelay: null as number | null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
const spies = vi.hoisted(() => ({ write: vi.fn(), remove: vi.fn(), writes: [] as Array<{ key: string; title: string; base: string | null }> }));
vi.mock('@/lib/ticketDraft', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ticketDraft')>(),
  readTicketDraftRecord: async (key: string) => {
    if (store.readDelay !== null) await new Promise(resolve => setTimeout(resolve, store.readDelay!));
    return store.records.get(key) ?? null;
  },
  writeTicketDraft: async (key: string, value: unknown, baseVersion?: string | null) => {
    spies.write(key);
    spies.writes.push({ key, title: (value as { formData: { title: string } }).formData.title, base: baseVersion ?? null });
    store.records.set(key, { value, baseVersion: baseVersion ?? null });
  },
  deleteTicketDraft: async (key: string) => { spies.remove(key); store.records.delete(key); },
}));

const mocks = vi.hoisted(() => ({
  noop: vi.fn(),
  addTicket: vi.fn(),
  updateTicket: vi.fn(),
  getTemplate: vi.fn(),
  uploadAttachment: vi.fn(),
  empty: [] as never[],
  getTicket: vi.fn(),
  ticket: { id: 't1', title: 'Skrivaren', description: 'Enkel text', notes: 'Egen anteckning', solution: 'Byt toner', status: 'open', priority: 'medium',
    requester_id: 'c1', template_id: null, created_at: '2026-09-08T10:00:00Z', updated_at: '2026-09-08T10:00:00Z' },
}));
vi.mock('@/lib/api', () => ({ api: { getTicket: mocks.getTicket, getTemplate: mocks.getTemplate } }));
vi.mock('@/hooks/useTicketMutations', () => ({ useTicketMutations: () => ({ addTicket: mocks.addTicket, updateTicket: mocks.updateTicket }) }));
vi.mock('@/hooks/useUsers', () => ({ useUsers: () => ({ users: mocks.empty }) }));
vi.mock('@/hooks/useSystemUsers', () => ({ useSystemUsers: () => ({ users: mocks.empty }) }));
vi.mock('@/hooks/useCompanies', () => ({ useCompanies: () => ({ companies: mocks.empty }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: mocks.empty, addCategory: mocks.noop }) }));
vi.mock('@/hooks/useTemplates', () => ({ useTemplates: () => ({ templates: mocks.empty }) }));
vi.mock('@/hooks/useTicketAttachments', () => ({ useTicketAttachments: () => ({ attachments: mocks.empty, uploadAttachment: mocks.uploadAttachment }) }));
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
  store.readDelay = null;
  spies.writes.length = 0;
  mocks.getTicket.mockResolvedValue(mocks.ticket);
  mocks.getTemplate.mockResolvedValue(undefined);
  mocks.updateTicket.mockReset();
  mocks.uploadAttachment.mockReset();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Fångar routerns navigate så att ett test kan byta route-parameter utan att formuläret avmonteras av testet.
const router = { navigate: null as null | ReturnType<typeof useNavigate> };
const NavigateProbe = () => { router.navigate = useNavigate(); return null; };
let client: QueryClient;
const renderAt = (url: string, entries: Array<string | { pathname: string; state: unknown }> = [url], options: { cached?: unknown } = {}) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // En rad som redan ligger i cachen (t.ex. från ärendevyn) innan formuläret öppnas.
  if (options.cached) client.setQueryData(['tickets', 'detail', 't1'], options.cached);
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
const OWN_BASE = '2026-09-10T13:00:00Z';
const STALE_BASE = '2026-09-07T09:00:00Z';
const FOREIGN = 'Ärendet har ändrats av någon annan sedan du öppnade det.';
const RELOAD = 'Läs in senaste versionen';
const draftTitle = (key: string) => (store.records.get(key)!.value as ReturnType<typeof draftOf>).formData.title;
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** En kollega sparar ärendet; formulärets query hämtas om via en riktig invalidering (som useCompanies gör). */
const colleagueSaves = async (changes: Record<string, unknown>, from: Record<string, unknown> = mocks.ticket) => {
  mocks.getTicket.mockResolvedValue({ ...from, ...changes, updated_at: NEWER_BASE });
  await act(() => client.invalidateQueries({ queryKey: ['tickets'] }));
};
const titleValue = () => (screen.getByLabelText(/^Titel/) as HTMLInputElement).value;
const answer = () => (screen.getByLabelText(/^Dator/) as HTMLInputElement).value;

// Ett ärende skapat från en mall med ett textfält, "Dator".
const TEMPLATE = { id: 'tp1', name: 'Datormall', template_type: 'dynamic', priority: 'medium',
  fields: [{ id: 'f1', field_name: 'dator', field_label: 'Dator', field_type: 'text', required: 0 }] };
const answersOf = (value: string) => [{ field_name: 'dator', field_label: 'Dator', field_value: value }];
const templated = { ...mocks.ticket, template_id: 'tp1', field_values: answersOf('PC-1') };
/** Formulärvärden exakt som servern fyller i dem för mocks.ticket. */
const serverFormData = () => ({ title: 'Skrivaren', description: migrateContent('Enkel text'), priority: 'medium', category: 'none', requesterId: 'c1',
  status: 'open', notes: migrateContent('Egen anteckning'), solution: migrateContent('Byt toner'), assigned_to: '', company_id: '' });

describe('TicketForm: formuläret fylls bara i från en nyhämtad rad', () => {
  it.each([
    [0, 0], [40, 40], [0, 40], [40, 0],
  ])('cachad gammal rad + utkast med den färska basen (läsning %ims, hämtning %ims): återställs och skrivs aldrig över', async (read, fetch) => {
    store.readDelay = read;
    mocks.getTicket.mockImplementation(async () => { await delay(fetch); return mocks.ticket; });
    store.records.set(EDIT_KEY, { value: draftOf('Utkasttitel'), baseVersion: BASE });
    renderAt('/tickets/t1/edit', undefined, { cached: { ...mocks.ticket, title: 'Cachad rubrik', updated_at: STALE_BASE } });
    await waitFor(() => expect(titleValue()).toBe('Utkasttitel'));
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    await settle(); await settle();
    expect(titleValue()).toBe('Utkasttitel');
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    expect(screen.queryByText(OLD_NOTICE)).toBeNull();
    expect(spies.remove).not.toHaveBeenCalled();
    // Skrivs något är det utkastet självt, med samma bas — aldrig serverns eller cachens värden.
    expect(spies.writes.filter(write => write.title !== 'Utkasttitel' || write.base !== BASE)).toEqual([]);
    expect(draftTitle(EDIT_KEY)).toBe('Utkasttitel');
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);
  });

  it('cachad gammal rad + utkast med den GAMLA radens bas: avgörs mot den nyhämtade versionen och väntar på val', async () => {
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), baseVersion: STALE_BASE });
    renderAt('/tickets/t1/edit', undefined, { cached: { ...mocks.ticket, title: 'Cachad rubrik', updated_at: STALE_BASE } });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE));
    expect(titleValue()).toBe('Skrivaren');
    await settle();
    expect(spies.write).not.toHaveBeenCalled();
    expect(draftTitle(EDIT_KEY)).toBe('Gammalt utkast');
  });
});

describe('TicketForm: serverns ärende ändras medan formuläret är öppet', () => {
  it('orört formulär: notis, inga värden ändras, inget skrivs; "Läs in senaste versionen" visar nya värden och mallsvar och erbjuder utkastet igen', async () => {
    mocks.getTicket.mockResolvedValue(templated);
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    store.records.set(EDIT_KEY, { value: draftOf('Gammalt utkast'), baseVersion: OTHER_BASE });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Skrivaren');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);

    await colleagueSaves({ title: 'Kollegans rubrik', field_values: answersOf('PC-2') }, templated);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));
    await settle();
    expect(titleValue()).toBe('Skrivaren');
    expect(answer()).toBe('PC-1');
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    expect(spies.write).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: RELOAD }));
    await waitFor(() => expect(titleValue()).toBe('Kollegans rubrik'));
    await waitFor(() => expect(answer()).toBe('PC-2'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('status')).not.toHaveTextContent(FOREIGN);
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.getByRole('button', { name: 'Återställ utkastet' })).toBeInTheDocument();
    await settle();
    expect(spies.write).not.toHaveBeenCalled();
    expect(spies.remove).not.toHaveBeenCalled();
    expect(draftTitle(EDIT_KEY)).toBe('Gammalt utkast');
  });

  it('osparade ändringar: notis, ändringarna och basen står kvar; "Läs in" frågar först och "Behåll innehållet" ändrar ingenting', async () => {
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'Mitt arbete' } });
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));

    await colleagueSaves({ title: 'Kollegans rubrik' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));
    expect(titleValue()).toBe('Mitt arbete');
    expect(screen.getByText('Osparade ändringar')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Titel/), { target: { value: 'Mitt arbete 2' } });
    await waitFor(() => expect(draftTitle(EDIT_KEY)).toBe('Mitt arbete 2'));
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);

    fireEvent.click(screen.getByRole('button', { name: RELOAD }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Dina osparade ändringar går förlorade.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Behåll innehållet' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(titleValue()).toBe('Mitt arbete 2');
    expect(screen.getByRole('status')).toHaveTextContent(FOREIGN);
    expect(spies.remove).not.toHaveBeenCalled();
    expect(draftTitle(EDIT_KEY)).toBe('Mitt arbete 2');
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);

    fireEvent.click(screen.getByRole('button', { name: RELOAD }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: RELOAD }));
    await waitFor(() => expect(titleValue()).toBe('Kollegans rubrik'));
    expect(store.records.has(EDIT_KEY)).toBe(false);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await settle();
    expect(store.records.has(EDIT_KEY)).toBe(false);
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
  });

  it('osparade ändringar som lämnas utan omladdning ber om ett val nästa gång formuläret öppnas', async () => {
    renderAt('/tickets/t1/edit');
    fireEvent.change(await title(), { target: { value: 'Mitt arbete' } });
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));
    await colleagueSaves({ title: 'Kollegans rubrik' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));

    cleanup();
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Kollegans rubrik');
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(draftTitle(EDIT_KEY)).toBe('Mitt arbete');
  });

  it('ett mallsvar som en kollega ändrat skrivs inte över: efter omladdning skickar sparningen det nya svaret', async () => {
    mocks.getTicket.mockResolvedValue(templated);
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    await colleagueSaves({ field_values: answersOf('PC-2') }, templated);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));
    expect(answer()).toBe('PC-1');
    fireEvent.click(screen.getByRole('button', { name: RELOAD }));
    await waitFor(() => expect(answer()).toBe('PC-2'));
    // DynamicFieldsForm meddelar sina startvärden i en effekt; en användare hinner aldrig klicka före den.
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.updateTicket).toHaveBeenCalledTimes(1));
    expect(mocks.updateTicket.mock.calls[0][2]).toEqual([{ fieldName: 'dator', fieldLabel: 'Dator', fieldValue: 'PC-2' }]);
  });

  it('ett återställt utkast som bara skiljer sig i ett mallsvar räknas som osparat', async () => {
    mocks.getTicket.mockResolvedValue(templated);
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    store.records.set(EDIT_KEY, { baseVersion: BASE, value: {
      ...draftOf('x'), formData: serverFormData(), selectedTemplate: TEMPLATE,
      customFieldValues: [{ fieldName: 'dator', fieldLabel: 'Dator', fieldValue: 'PC-9' }],
    } });
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-9'));
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    expect(await screen.findByText('Osparade ändringar')).toBeInTheDocument();
  });

  it('egen sparning: basen kommer från PUT-svaret; en kollegas version som landar under bilageuppladdningen visas som notis efteråt', async () => {
    const key = ['tickets', 'detail', 't1'];
    store.records.set(EDIT_KEY, { baseVersion: BASE, value: { ...draftOf('Mitt arbete'), pendingFiles: [new File(['x'], 'logg.txt')] } });
    mocks.updateTicket.mockImplementation(async () => {
      const own = { ...mocks.ticket, title: 'Mitt arbete', description: '<p>Utkast</p>', updated_at: OWN_BASE };
      client.setQueryData(key, own);
      return own;
    });
    mocks.uploadAttachment.mockImplementation(async () => {
      client.setQueryData(key, { ...mocks.ticket, title: 'Kollegans rubrik', updated_at: NEWER_BASE });
      return null;
    });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Mitt arbete');
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    expect(await screen.findByText(/kunde inte laddas upp/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));
    expect(titleValue()).toBe('Mitt arbete');
  });

  it('egen sparning utan kollega: ingen notis, inte ens när den egna versionen hämtas om, och utkastet får PUT-svarets bas', async () => {
    const key = ['tickets', 'detail', 't1'];
    const own = { ...mocks.ticket, title: 'Mitt arbete', description: '<p>Utkast</p>', updated_at: OWN_BASE };
    store.records.set(EDIT_KEY, { baseVersion: BASE, value: { ...draftOf('Mitt arbete'), pendingFiles: [new File(['x'], 'logg.txt')] } });
    mocks.updateTicket.mockImplementation(async () => { client.setQueryData(key, own); return own; });
    mocks.uploadAttachment.mockResolvedValue(null);
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Mitt arbete');
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    expect(await screen.findByText(/kunde inte laddas upp/)).toBeInTheDocument();
    mocks.getTicket.mockResolvedValue(own);
    await act(() => client.invalidateQueries({ queryKey: ['tickets'] }));
    await settle();
    expect(screen.getByRole('status')).not.toHaveTextContent(FOREIGN);
    await waitFor(() => expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(OWN_BASE));
  });

  it('egen sparning: basen kommer från PUT-svaret även när cachen har en annan version när sparningen löser sig', async () => {
    const key = ['tickets', 'detail', 't1'];
    store.records.set(EDIT_KEY, { baseVersion: BASE, value: { ...draftOf('Mitt arbete'), pendingFiles: [new File(['x'], 'logg.txt')] } });
    mocks.updateTicket.mockImplementation(async () => {
      // En kollegas version hinner in i cachen innan vår sparning löser sig med sin egen PUT-rad.
      client.setQueryData(key, { ...mocks.ticket, title: 'Kollegans rubrik', updated_at: NEWER_BASE });
      return { ...mocks.ticket, title: 'Mitt arbete', description: '<p>Utkast</p>', updated_at: OWN_BASE };
    });
    mocks.uploadAttachment.mockResolvedValue(null);
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Mitt arbete');
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    expect(await screen.findByText(/kunde inte laddas upp/)).toBeInTheDocument();
    await waitFor(() => expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(OWN_BASE));
    expect(screen.getByRole('status')).toHaveTextContent(FOREIGN);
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
    expect(titleValue()).toBe('Mitt arbete');
    expect(screen.getByRole('status')).not.toHaveTextContent(FOREIGN);
    expect(screen.getByText('Osparade ändringar')).toBeInTheDocument();
    expect(draftTitle(EDIT_KEY)).toBe('Mitt arbete');
    expect(store.records.get(EDIT_KEY)!.baseVersion).toBe(BASE);
  });
});

describe('TicketForm: mallsvarens utgångsläge är det formuläret visar när mallen laddats', () => {
  const dator = { id: 'f1', field_name: 'dator', field_label: 'Dator', field_type: 'text', required: 0 };
  it.each([
    ['ett fält som lagts till i mallen senare', [dator, { id: 'f2', field_name: 'rum', field_label: 'Rum', field_type: 'text', required: 0 }], answersOf('PC-1')],
    ['ett standardvärde i mallen', [dator, { id: 'f2', field_name: 'rum', field_label: 'Rum', field_type: 'text', required: 0, default_value: 'Kontor' }], answersOf('PC-1')],
    ['ett sparat svar för ett borttaget fält', [dator], [...answersOf('PC-1'), { field_name: 'gammal', field_label: 'Gammal', field_value: 'x' }]],
  ])('orört mallärende med %s: inte osparat, skriver inget och utkastet väntar kvar på val', async (_name, fields, answers) => {
    mocks.getTicket.mockResolvedValue({ ...templated, field_values: answers });
    mocks.getTemplate.mockResolvedValue({ ...TEMPLATE, fields });
    store.records.set(EDIT_KEY, { value: draftOf('Mitt riktiga utkast'), baseVersion: OTHER_BASE });
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    await settle(); await settle();
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    expect(spies.write).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    expect(screen.getByRole('button', { name: 'Återställ utkastet' })).toBeInTheDocument();
    expect(draftTitle(EDIT_KEY)).toBe('Mitt riktiga utkast');
  });

  it('en verklig ändring av ett mallsvar är osparad och sparas som utkast', async () => {
    mocks.getTicket.mockResolvedValue(templated);
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    await settle();
    fireEvent.change(screen.getByLabelText(/^Dator/), { target: { value: 'PC-7' } });
    expect(await screen.findByText('Osparade ändringar')).toBeInTheDocument();
    await waitFor(() => expect(store.records.has(EDIT_KEY)).toBe(true));
  });

  it('"Rensa mall" som tar bort synliga svar räknas som en ändring', async () => {
    mocks.getTicket.mockResolvedValue(templated);
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    await settle();
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Rensa mall/ }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Rensa mall' }));
    expect(await screen.findByText('Osparade ändringar')).toBeInTheDocument();
  });

  it('"Rensa mall" tar beskrivningen från versionen formuläret fylldes i från, inte från en senare hämtning', async () => {
    mocks.getTicket.mockResolvedValue({ ...templated, description: '' });
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    await colleagueSaves({ description: 'Kollegans beskrivning' }, { ...templated, description: '' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));
    fireEvent.click(screen.getByRole('button', { name: /Rensa mall/ }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Rensa mall' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.updateTicket).toHaveBeenCalledTimes(1));
    expect(mocks.updateTicket.mock.calls[0][1].description).not.toBe('Kollegans beskrivning');
  });
});

describe('TicketForm: väntande utkast med mallsvar', () => {
  const pendingWithAnswer = () => store.records.set(EDIT_KEY, { baseVersion: OTHER_BASE, value: {
    ...draftOf('x'), formData: serverFormData(), selectedTemplate: TEMPLATE,
    customFieldValues: [{ fieldName: 'dator', fieldLabel: 'Dator', fieldValue: 'PC-9' }],
  } });

  it('"Återställ utkastet" visar utkastets svar i fälten, är osparat och sparningen skickar det som syns', async () => {
    mocks.getTicket.mockResolvedValue(templated);
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    pendingWithAnswer();
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    expect(screen.getByRole('status')).toHaveTextContent(OLD_NOTICE);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Återställ utkastet' }));
    await waitFor(() => expect(answer()).toBe('PC-9'));
    expect(await screen.findByText('Osparade ändringar')).toBeInTheDocument();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.updateTicket).toHaveBeenCalledTimes(1));
    expect(mocks.updateTicket.mock.calls[0][2]).toEqual([{ fieldName: 'dator', fieldLabel: 'Dator', fieldValue: 'PC-9' }]);
  });

  it('"Släng utkastet" efter återställningen visar serverns svar igen, är rent och sparningen skickar serverns svar', async () => {
    mocks.getTicket.mockResolvedValue(templated);
    mocks.getTemplate.mockResolvedValue(TEMPLATE);
    pendingWithAnswer();
    renderAt('/tickets/t1/edit');
    await waitFor(() => expect(answer()).toBe('PC-1'));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Återställ utkastet' }));
    await waitFor(() => expect(answer()).toBe('PC-9'));
    fireEvent.click(screen.getByRole('button', { name: 'Släng utkastet' }));
    await waitFor(() => expect(answer()).toBe('PC-1'));
    await settle();
    expect(screen.queryByText('Osparade ändringar')).toBeNull();
    expect(store.records.has(EDIT_KEY)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.updateTicket).toHaveBeenCalledTimes(1));
    expect(mocks.updateTicket.mock.calls[0][2]).toEqual([{ fieldName: 'dator', fieldLabel: 'Dator', fieldValue: 'PC-1' }]);
  });
});

describe('TicketForm: egen sparning med bilagor och en kollegas version', () => {
  const key = ['tickets', 'detail', 't1'];
  const withFile = () => store.records.set(EDIT_KEY, { baseVersion: BASE, value: { ...draftOf('Mitt arbete'), pendingFiles: [new File(['x'], 'logg.txt')] } });
  const ownSave = () => mocks.updateTicket.mockImplementation(async () => {
    const own = { ...mocks.ticket, title: 'Mitt arbete', description: '<p>Utkast</p>', updated_at: OWN_BASE };
    client.setQueryData(key, own);
    return own;
  });

  it('ingen notis medan sparningen (även bilageuppladdningen) pågår; den visas när sparningen är klar', async () => {
    withFile(); ownSave();
    let finishUpload!: (result: null) => void;
    mocks.uploadAttachment.mockImplementation(() => new Promise(resolve => { finishUpload = resolve; }));
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Mitt arbete');
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.uploadAttachment).toHaveBeenCalledTimes(1));
    act(() => { client.setQueryData(key, { ...mocks.ticket, title: 'Kollegans rubrik', updated_at: NEWER_BASE }); });
    await settle();
    expect(screen.getByRole('status')).not.toHaveTextContent(FOREIGN);
    await act(async () => { finishUpload(null); });
    expect(await screen.findByText(/kunde inte laddas upp/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));
  });

  it('"Läs in senaste versionen" efter misslyckade bilagor frågar först; "Behåll innehållet" behåller banner och filer', async () => {
    withFile(); ownSave();
    mocks.uploadAttachment.mockImplementation(async () => {
      client.setQueryData(key, { ...mocks.ticket, title: 'Kollegans rubrik', updated_at: NEWER_BASE });
      return null;
    });
    renderAt('/tickets/t1/edit');
    expect((await title()).value).toBe('Mitt arbete');
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    expect(await screen.findByText(/kunde inte laddas upp/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(FOREIGN));

    fireEvent.click(screen.getByRole('button', { name: RELOAD }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Dina osparade ändringar går förlorade.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Behåll innehållet' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(screen.getByText(/kunde inte laddas upp/)).toBeInTheDocument();
    expect(screen.getAllByText(/logg\.txt/).length).toBeGreaterThan(0);
    expect(titleValue()).toBe('Mitt arbete');
    expect(spies.remove).not.toHaveBeenCalled();
    expect((store.records.get(EDIT_KEY)!.value as { pendingFiles: File[] }).pendingFiles).toHaveLength(1);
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
