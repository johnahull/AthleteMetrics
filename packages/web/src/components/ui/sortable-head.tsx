import type { KeyboardEvent, ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { TableHead } from "@/components/ui/table";

type SortDirection = "asc" | "desc";

const ariaSort = (active: boolean, direction: SortDirection) =>
  !active ? "none" : direction === "asc" ? "ascending" : "descending";

interface SortableThProps {
  column: string;
  sortColumn: string | null;
  sortDirection: SortDirection;
  onSort: (column: any) => void;
  /** Cell padding, like the other headings of the table */
  className: string;
  children: ReactNode;
}

/** Sortable heading of a plain `<table>`: the arrow shows the direction, a double arrow an unsorted column. */
export function SortableTh({ column, sortColumn, sortDirection, onSort, className, children }: SortableThProps) {
  const active = sortColumn === column;
  const [Icon, state] = !active ? [ArrowUpDown, "unsorted"] : sortDirection === "asc" ? [ArrowUp, "asc"] : [ArrowDown, "desc"];
  return (
    <th
      className={`${className} cursor-pointer hover:bg-gray-100`}
      onClick={() => onSort(column)}
      data-testid={`sort-header-${column}`}
      aria-sort={ariaSort(active, sortDirection)}
    >
      <div className="flex items-center gap-2">
        {children}
        <Icon className="h-4 w-4" data-testid={`icon-sort-${state}`} />
      </div>
    </th>
  );
}

interface SortableTableHeadProps {
  active: boolean;
  direction: SortDirection;
  onSort: () => void;
  className: string;
  role: "button" | "columnheader";
  children: ReactNode;
}

/** Sortable heading of a shadcn `Table` that also sorts with Enter and Space. The caller draws the sort icon. */
export function SortableTableHead({ active, direction, onSort, className, role, children }: SortableTableHeadProps) {
  return (
    <TableHead
      className={className}
      onClick={onSort}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSort();
        }
      }}
      tabIndex={0}
      role={role}
      aria-sort={ariaSort(active, direction)}
    >
      {children}
    </TableHead>
  );
}
