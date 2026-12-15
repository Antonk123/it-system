// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TicketForm from './TicketForm';
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'test-user' } }) }));
vi.mock('@/hooks/useTicketDraft', () => ({ useTicketDraft: () => ({ ready: true, storageError: false, restoreError: false, restored: false, clear: async () => {}, resume: () => {}, discard: async () => {} }) }));

const mocks = vi.hoisted(() => ({
  noop: vi.fn(),
  updateTicket: vi.fn(),
  empty: [] as never[],
  getTicket: vi.fn(),
  ticket: { id: 't1', title: 'Skrivaren', description: '<p>Hej</p>', status: 'open', priority: 'medium', requester_id: 'c1',
    assigned_to: 'u1', company_id: 'co1', template_id: null, created_at: '2026-09-08T10:00:00Z', updated_at: '2026-09-08T10:00:00Z' },
}));
vi.mock('@/lib/api', () => ({ api: { getTicket: mocks.getTicket, getTemplate: mocks.noop } }));
vi.mock('@/hooks/useTicketMutations', () => ({ useTicketMutations: () => ({ addTicket: mocks.noop, updateTicket: mocks.updateTicket }) }));
vi.mock('@/hooks/useUsers', () => ({ useUsers: () => ({ users: mocks.empty }) }));
vi.mock('@/hooks/useSystemUsers', () => ({ useSystemUsers: () => ({ users: [{ id: 'u1', email: 'u1@example.com', displayName: 'Ulla' }] }) }));
vi.mock('@/hooks/useCompanies', () => ({ useCompanies: () => ({ companies: [{ id: 'co1', name: 'Bolag Ett' }] }) }));
vi.mock('@/hooks/useCategories', () => ({ useCategories: () => ({ categories: mocks.empty, addCategory: mocks.noop }) }));
vi.mock('@/hooks/useTemplates', () => ({ useTemplates: () => ({ templates: mocks.empty }) }));
vi.mock('@/hooks/useTicketAttachments', () => ({ useTicketAttachments: () => ({ attachments: mocks.empty }) }));
vi.mock('@/hooks/useTicketChecklists', () => ({ useTicketChecklists: () => ({ items: mocks.empty }) }));
vi.mock('@/hooks/useChecklistTemplates', () => ({ useChecklistTemplates: () => ({ templates: mocks.empty, fetchTemplates: mocks.noop }) }));
vi.mock('@/components/UserCombobox', () => ({ UserCombobox: () => null }));
vi.mock('@/components/CategoryCombobox', () => ({ CategoryCombobox: () => null }));
vi.mock('@/components/TemplateCombobox', () => ({ TemplateCombobox: () => null }));
vi.mock('@/components/ui/rich-text-editor', () => ({ RichTextEditor: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getTicket.mockResolvedValue(mocks.ticket);
  mocks.updateTicket.mockResolvedValue(undefined);
  // jsdom saknar det Radix Select kräver för att öppna listan.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const renderEdit = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/tickets/t1/edit']}>
      <Routes>
        <Route path="/tickets" element={<p>Ärendelista</p>} />
        <Route path="/tickets/:id/edit" element={<TicketForm />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const choose = async (label: string, option: string) => {
  const trigger = screen.getByLabelText(label);
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

describe('TicketForm redigering: rensa handläggare och företag', () => {
  it('skickar null (inte undefined) när Tilldelad och Företag töms, så servern rensar värdena', async () => {
    renderEdit();
    await screen.findByDisplayValue('Skrivaren');
    await waitFor(() => expect(screen.getByLabelText('Tilldelad')).toHaveTextContent('Ulla'));
    await choose('Tilldelad', 'Ingen tilldelad');
    await choose('Företag', 'Inget företag');
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.updateTicket).toHaveBeenCalledTimes(1));
    const [id, updates] = mocks.updateTicket.mock.calls[0];
    expect(id).toBe('t1');
    expect(updates.assigned_to).toBeNull();
    expect(updates.company_id).toBeNull();
    expect(JSON.parse(JSON.stringify(updates))).toMatchObject({ assigned_to: null, company_id: null });
  });

  it('behåller valda värden oförändrade när de inte töms', async () => {
    renderEdit();
    await screen.findByDisplayValue('Skrivaren');
    await waitFor(() => expect(screen.getByLabelText('Tilldelad')).toHaveTextContent('Ulla'));
    fireEvent.click(screen.getByRole('button', { name: 'Spara ändringar' }));
    await waitFor(() => expect(mocks.updateTicket).toHaveBeenCalledTimes(1));
    expect(mocks.updateTicket.mock.calls[0][1]).toMatchObject({ assigned_to: 'u1', company_id: 'co1' });
  });
});
