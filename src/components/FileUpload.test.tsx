// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FileUpload } from './FileUpload';
import type { TicketAttachment } from '@/hooks/useTicketAttachments';

vi.mock('@/components/SecureAttachment', () => ({
  SecureImage: ({ alt }: { alt: string }) => <img alt={alt} />,
  SecureDownloadLink: ({ children }: { children: React.ReactNode }) => <a href="#fil">{children}</a>,
}));
afterEach(cleanup);

const attachment = { id: 'a1', fileName: 'faktura.pdf', fileType: 'application/pdf', fileSize: 2048 } as TicketAttachment;
const setup = (overrides: Partial<React.ComponentProps<typeof FileUpload>> = {}) => {
  const props = { attachments: [attachment], pendingFiles: [], onFilesSelect: vi.fn(), onRemovePending: vi.fn(), onRemoveAttachment: vi.fn(), ...overrides };
  render(<FileUpload {...props} />);
  return props;
};

describe('FileUpload borttagning', () => {
  it('sparad bilaga: X öppnar en bekräftelse och tar inte bort något förrän "Ta bort" väljs', async () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Ta bort bilaga' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Ta bort bilagan?' });
    expect(within(dialog).getByText(/tas bort direkt och kan inte ångras/)).toBeInTheDocument();
    expect(props.onRemoveAttachment).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ta bort' }));
    expect(props.onRemoveAttachment).toHaveBeenCalledTimes(1);
    expect(props.onRemoveAttachment).toHaveBeenCalledWith(attachment);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('"Avbryt" lämnar bilagan orörd och stänger dialogen', async () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Ta bort bilaga' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Avbryt' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(props.onRemoveAttachment).not.toHaveBeenCalled();
  });

  it('fil som ännu inte laddats upp tas bort direkt utan bekräftelse', () => {
    const props = setup({ attachments: [], pendingFiles: [new File(['x'], 'ny.txt', { type: 'text/plain' })] });
    fireEvent.click(screen.getByRole('button', { name: 'Ta bort bilaga' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(props.onRemovePending).toHaveBeenCalledWith(0);
  });
});
