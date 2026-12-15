// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PaginationControls } from './PaginationControls';

afterEach(cleanup);
const setup = (currentPage: number, totalPages = 5) => {
  const onPageChange = vi.fn();
  render(<PaginationControls currentPage={currentPage} totalPages={totalPages} pageSize={20} onPageChange={onPageChange} onPageSizeChange={vi.fn()} />);
  return onPageChange;
};

describe('PaginationControls', () => {
  it('är en svensk navigering med riktiga knappar', () => {
    setup(2);
    const nav = screen.getByRole('navigation', { name: 'Sidnavigering' });
    expect(nav).toBeInTheDocument();
    for (const name of ['Gå till föregående sida', 'Gå till nästa sida', '1', '2', '3']) {
      const control = screen.getByRole('button', { name });
      expect(control.tagName).toBe('BUTTON');
      expect(control).toHaveAttribute('type', 'button');
    }
    expect(screen.getByText('Föregående')).toBeInTheDocument();
    expect(screen.getByText('Nästa')).toBeInTheDocument();
    expect(screen.queryByText(/Previous|Next/)).toBeNull();
    expect(screen.getByRole('button', { name: '2' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '3' })).not.toHaveAttribute('aria-current');
  });

  it('sidknapparna är fokuserbara (tabbordning) och aktiveras via click, som Enter/Space ger på en button', () => {
    const onPageChange = setup(1);
    const two = screen.getByRole('button', { name: '2' });
    two.focus();
    expect(two).toHaveFocus();
    expect(two.tabIndex).toBe(0);
    fireEvent.click(two);
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('inaktiverar Föregående på första och Nästa på sista sidan', () => {
    setup(1);
    expect(screen.getByRole('button', { name: 'Gå till föregående sida' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Gå till nästa sida' })).toBeEnabled();
    cleanup();
    const onPageChange = setup(5);
    expect(screen.getByRole('button', { name: 'Gå till nästa sida' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Gå till föregående sida' }));
    expect(onPageChange).toHaveBeenCalledWith(4);
  });
});
