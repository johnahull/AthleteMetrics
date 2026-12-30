import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SortableTableHead, SortableTh } from '../sortable-head';

const inRow = (cell: React.ReactNode) => render(<table><thead><tr>{cell}</tr></thead></table>);

describe('SortableTh', () => {
  it.each([
    ['value', 'asc', 'ascending', 'icon-sort-asc'],
    ['value', 'desc', 'descending', 'icon-sort-desc'],
    ['team', 'asc', 'none', 'icon-sort-unsorted'],
    [null, 'desc', 'none', 'icon-sort-unsorted'],
  ] as const)('sorted by %s %s reads as %s', (sortColumn, sortDirection, ariaSort, icon) => {
    const onSort = vi.fn();
    inRow(<SortableTh column="value" sortColumn={sortColumn} sortDirection={sortDirection} onSort={onSort} className="px-4 py-3">Value</SortableTh>);
    const head = screen.getByTestId('sort-header-value');
    expect(head).toHaveAttribute('aria-sort', ariaSort);
    expect(head).toHaveClass('px-4', 'py-3', 'cursor-pointer');
    expect(screen.getByTestId(icon)).toBeInTheDocument();
    fireEvent.click(head);
    expect(onSort).toHaveBeenCalledWith('value');
  });
});

describe('SortableTableHead', () => {
  it('sorts on click, Enter and Space, not on other keys', () => {
    const onSort = vi.fn();
    inRow(<SortableTableHead active direction="desc" onSort={onSort} className="x" role="columnheader">Date</SortableTableHead>);
    const head = screen.getByRole('columnheader', { name: 'Date' });
    expect(head).toHaveAttribute('aria-sort', 'descending');
    expect(head).toHaveAttribute('tabindex', '0');
    fireEvent.click(head);
    fireEvent.keyDown(head, { key: 'Enter' });
    fireEvent.keyDown(head, { key: ' ' });
    fireEvent.keyDown(head, { key: 'Tab' });
    expect(onSort).toHaveBeenCalledTimes(3);
  });
});
