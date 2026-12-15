// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const mocks = vi.hoisted(() => ({
  useTickets: vi.fn(), updateTicket: vi.fn(), storage: {} as Record<string, string>,
  toastSuccess: vi.fn(), exportTickets: vi.fn(async () => {}),
}));
vi.mock('@/hooks/useTickets', () => ({ useTickets: mocks.useTickets }));
vi.mock('@/hooks/useUsers', () => ({ useUsers: () => ({ users: [] }) }));
vi.mock('@/hooks/useCompanies', () => ({ useCompanies: () => ({ companies: [] }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin' } }) }));
vi.mock('@/lib/api', () => ({ api: { exportTickets: mocks.exportTickets } }));
vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess, error: vi.fn() } }));
vi.mock('@/components/ImportDialog', () => ({ ImportDialog: ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => open ? <div><p>Importdialog</p><button onClick={() => onOpenChange(false)}>Stäng importen</button></div> : null }))
vi.mock('@/components/TicketTable', () => ({ TicketTable: () => <p>Tabellvy</p> }));
vi.mock('@/components/UnifiedFilterBar', () => ({ UnifiedFilterBar: () => null }));
vi.mock('@/components/KanbanView', () => ({
  KanbanView: ({ onTicketClick, onStatusChange }: { onTicketClick?: (id: string) => void; onStatusChange: (id: string, status: string) => void }) => (
    <div>
      <button onClick={() => onTicketClick?.('t1')}>Öppna kort</button>
      <button onClick={() => onStatusChange('t1', 'resolved')}>Släpp på Löst</button>
      <button onClick={() => onStatusChange('t1', 'waiting')}>Släpp på Väntar</button>
    </div>
  ),
}));
import TicketList from './TicketList';

const ticket = { id: 't1', title: 'Skrivaren', status: 'open', priority: 'medium', createdAt: new Date(), updatedAt: new Date() };
const Detail = () => { const location = useLocation(); return <p>Detalj från {String(location.state?.from)}</p>; };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.storage = { ticket_view_mode: 'kanban' };
  vi.stubGlobal('localStorage', { getItem: (key: string) => mocks.storage[key] ?? null, setItem: (key: string, value: string) => { mocks.storage[key] = value; }, removeItem: vi.fn() });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  mocks.updateTicket.mockResolvedValue(undefined);
  mocks.useTickets.mockReturnValue({
    tickets: [ticket], isLoading: false, refetch: vi.fn(), updateTicket: mocks.updateTicket, bulkUpdateTickets: vi.fn(),
    pagination: { page: 1, limit: 50, total: 120, totalPages: 3 },
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup(url = '/tickets') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/tickets" element={<TicketList />} />
        <Route path="/tickets/:id" element={<Detail />} />
      </Routes>
    </MemoryRouter>,
  );
}
const desktop = (container: HTMLElement) => container.querySelector('div.hidden.md\\:block') as HTMLElement;
const lastQuery = () => mocks.useTickets.mock.calls.at(-1)![0];

describe('Kanban: sidbläddring och navigering', () => {
  it('visar sidnumrering och "Visar x–y av z" i Kanban-vyn precis som i tabellen', async () => {
    const { container } = setup();
    expect(await screen.findByText('Öppna kort')).toBeInTheDocument();
    expect(screen.getByText(/Visar 1-50 av 120 ärenden/)).toBeInTheDocument();
    const pager = within(desktop(container)).getByRole('navigation', { name: 'Sidnavigering' });
    fireEvent.click(within(pager).getByRole('button', { name: '2' }));
    await waitFor(() => expect(lastQuery().page).toBe(2));
  });

  it('efter sidbyte hamnar fokus på rubriken i stället för att falla till body när sidnumreringen byggs om', async () => {
    const { container } = setup();
    await screen.findByText('Öppna kort');
    const pager = within(desktop(container)).getByRole('navigation', { name: 'Sidnavigering' });
    fireEvent.click(within(pager).getByRole('button', { name: '2' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Ärenden' })).toHaveFocus());
  });

  it('visar ingen sidnumrering när allt ryms på en sida', async () => {
    mocks.useTickets.mockReturnValue({ ...mocks.useTickets(), pagination: { page: 1, limit: 50, total: 3, totalPages: 1 } });
    const { container } = setup();
    await screen.findByText('Öppna kort');
    expect(within(desktop(container)).queryByRole('navigation', { name: 'Sidnavigering' })).toBeNull();
  });

  it('kort som öppnas bär med sig var användaren kom ifrån (flik, filter, sök)', async () => {
    setup('/tickets?status=waiting&search=skrivare');
    fireEvent.click(await screen.findByText('Öppna kort'));
    expect(await screen.findByText('Detalj från /tickets?status=waiting&search=skrivare')).toBeInTheDocument();
  });

  it('upplyser om var ärendet hamnade när det släpps på en status utanför aktuell flik', async () => {
    setup();
    fireEvent.click(await screen.findByText('Släpp på Löst'));
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('Ärendet flyttades till Löst och visas under Avslutade.'));
    expect(mocks.updateTicket).toHaveBeenCalledWith('t1', { status: 'resolved' });
  });

  it('behåller den vanliga statusnotisen när målstatusen ligger i aktuell flik', async () => {
    setup();
    fireEvent.click(await screen.findByText('Släpp på Väntar'));
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('Status uppdaterad till Väntar'));
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
  });
});

describe('Mer-menyn', () => {
  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Mer' }));

  it('visar vilken vy som är aktiv och stängs när en vy väljs', async () => {
    mocks.storage = {};
    setup();
    openMenu();
    const tabell = await screen.findByRole('button', { name: 'Tabell' });
    const kanban = screen.getByRole('button', { name: 'Kanban' });
    expect(tabell).toHaveAttribute('aria-pressed', 'true');
    expect(kanban).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(kanban);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Exportera' })).toBeNull());
    expect(await screen.findByText('Öppna kort')).toBeInTheDocument();
    openMenu();
    expect(await screen.findByRole('button', { name: 'Kanban' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Tabell' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('Kompakt vy visar sitt läge och stänger menyn', async () => {
    mocks.storage = {};
    setup();
    openMenu();
    const compact = await screen.findByRole('button', { name: 'Kompakt vy' });
    expect(compact).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(compact);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Exportera' })).toBeNull());
    openMenu();
    expect(await screen.findByRole('button', { name: 'Kompakt vy' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('Exportera och Importera når funktionerna och stänger menyn', async () => {
    setup();
    openMenu();
    fireEvent.click(await screen.findByRole('button', { name: 'Importera' }));
    expect(await screen.findByText('Importdialog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Exportera' })).toBeNull();
  });

  it('menyn har ett tillgängligt namn', async () => {
    setup();
    openMenu();
    expect(await screen.findByRole('dialog', { name: 'Fler åtgärder' })).toBeInTheDocument();
  });

  it('fokus går tillbaka till "Mer" när importdialogen stängs', async () => {
    setup();
    openMenu();
    fireEvent.click(await screen.findByRole('button', { name: 'Importera' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stäng importen' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mer' })).toHaveFocus());
  });
});
