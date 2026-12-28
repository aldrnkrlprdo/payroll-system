import { Group, Pagination, Select, Table, Text, UnstyledButton, type TableThProps } from '@mantine/core';
import { useMemo, useState, type ReactNode } from 'react';

// Sorting and paging for the system's tables: a sortable column heading, the pager under a table,
// and useTable, which sorts and pages a list loaded whole.

export type SortDir = 'asc' | 'desc';
export interface Sort<K extends string = string> {
  by: K;
  dir: SortDir;
}

export const PAGE_SIZES = [25, 50, 100, 200] as const;
export const DEFAULT_PAGE_SIZE = 25;

/** A column heading that sorts the table by it: the first click ascending, the next descending. */
export function SortTh<K extends string>({
  by,
  sort,
  onSort,
  children,
  ...th
}: { by: K; sort: Sort<K>; onSort: (s: Sort<K>) => void; children: ReactNode } & Omit<TableThProps, 'children'>) {
  const active = sort.by === by;
  const right = th.ta === 'right';
  const arrow = (
    <Text span c={active ? undefined : 'dimmed'} fz="xs">
      {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
    </Text>
  );
  return (
    <Table.Th aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined} {...th}>
      <UnstyledButton fw={700} fz="sm" style={{ whiteSpace: 'nowrap' }} onClick={() => onSort({ by, dir: active && sort.dir === 'asc' ? 'desc' : 'asc' })}>
        {right && <>{arrow} </>}
        {children}
        {!right && <> {arrow}</>}
      </UnstyledButton>
    </Table.Th>
  );
}

/** Under a table: which rows show, rows per page, and the page buttons. Nothing for an empty table, which says so itself. */
export function TablePager({
  total,
  page,
  pageSize,
  onPage,
  onPageSize,
  noun = 'row',
}: {
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  /** What a row is, e.g. "employee": "Showing 1–25 of 66 employees". */
  noun?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return null;
  return (
    <Group justify="space-between" mt="md" gap="sm">
      <Text size="sm" c="dimmed">
        {`Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total} ${noun}${total === 1 ? '' : 's'}`}
      </Text>
      <Group gap="sm">
        <Text size="sm" c="dimmed">
          Rows per page
        </Text>
        <Select w={80} size="xs" allowDeselect={false} data={PAGE_SIZES.map(String)} value={String(pageSize)} onChange={(v) => v && onPageSize(Number(v))} />
        <Text size="sm" c="dimmed">
          Page {page} of {pages}
        </Text>
        <Pagination total={pages} value={page} onChange={onPage} size="sm" withEdges />
      </Group>
    </Group>
  );
}

/** A column's sort value: text sorts alphabetically (numbers in text by value), numbers and ISO dates in order; blanks go last. */
export type SortValue = string | number | boolean | null | undefined;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compare(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return collator.compare(String(a), String(b));
}

/**
 * Sorts and pages a list loaded whole. `columns` gives each sortable column's value per row; money
 * as a string sorts as a number when passed through Number(). Changing the sort or the rows per
 * page goes back to the first page, and a list that shrinks keeps the page in range.
 */
export function useTable<T, K extends string>(
  rows: readonly T[] | undefined,
  columns: Record<K, (row: T) => SortValue>,
  initial: Sort<NoInfer<K>> | null = null,
  initialPageSize: number = DEFAULT_PAGE_SIZE,
) {
  const [sort, setSort] = useState<Sort<K> | null>(initial);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);

  const sorted = useMemo(() => {
    const list = [...(rows ?? [])];
    if (!sort) return list;
    const value = columns[sort.by];
    const sign = sort.dir === 'asc' ? 1 : -1;
    // Blanks last either way; the original order breaks ties.
    return list
      .map((row, k) => ({ row, k, v: value(row) }))
      .sort((a, b) => {
        const blankA = a.v === null || a.v === undefined || a.v === '';
        const blankB = b.v === null || b.v === undefined || b.v === '';
        if (blankA || blankB) return blankA === blankB ? a.k - b.k : blankA ? 1 : -1;
        return compare(a.v, b.v) * sign || a.k - b.k;
      })
      .map((x) => x.row);
    // columns is a fresh object each render; the sort only depends on its accessors' results.
  }, [rows, sort]);

  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, pages);
  return {
    /** Every row in sort order, e.g. for totals or exports. */
    sorted,
    /** The rows on the current page. */
    rows: sorted.slice((current - 1) * pageSize, current * pageSize),
    /** Spread on each SortTh. A column with no sort yet shows as unsorted. */
    sortProps: {
      sort: sort ?? ({ by: '' as K, dir: 'asc' } as Sort<K>),
      onSort: (s: Sort<K>) => {
        setSort(s);
        setPage(1);
      },
    },
    /** Spread on TablePager. */
    pagerProps: {
      total: sorted.length,
      page: current,
      pageSize,
      onPage: setPage,
      onPageSize: (size: number) => {
        setPageSize(size);
        setPage(1);
      },
    },
  };
}
