import { MultiSelect, Select, type MultiSelectProps, type SelectProps } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, qs } from '../lib/api';

interface EmployeeOption {
  id: number;
  employeeNo: string | null;
  fullName: string;
}

type Option = { value: string; label: string };

/** How the picker labels an employee, e.g. "DELA CRUZ, JUAN P. (EXO-0012)". */
export const employeeLabel = (fullName: string, employeeNo: string | null) => `${fullName}${employeeNo ? ` (${employeeNo})` : ''}`;

/** Employees matching a search term (by name or employee number), searched as the user stops typing. */
function useEmployeeSearch(term: string, { searchWhenEmpty }: { searchWhenEmpty: boolean }) {
  const [debounced] = useDebouncedValue(term.trim(), 250);
  const query = useQuery({
    queryKey: ['employee-picker', debounced],
    queryFn: () => api<{ rows: EmployeeOption[] }>(`/employees${qs({ search: debounced, pageSize: 20 })}`),
    enabled: searchWhenEmpty || debounced !== '',
    placeholderData: keepPreviousData,
  });
  return { query, term: debounced };
}

/** Searchable employee select (by name or employee number). The value is the employee id. */
export function EmployeePicker({
  value,
  onChange,
  initialLabel,
  ...props
}: Omit<SelectProps, 'value' | 'onChange' | 'data'> & {
  value: number | null;
  onChange: (id: number | null) => void;
  /** Label of the current value, shown before any search. */
  initialLabel?: string;
}) {
  const [search, setSearch] = useState('');
  // The chosen option stays listed even when a later search doesn't return it.
  const [chosen, setChosen] = useState<Option | null>(value && initialLabel ? { value: String(value), label: initialLabel } : null);
  // After a pick, the box shows the chosen label: that is not a search.
  const term = chosen && search === chosen.label ? '' : search;
  const { query } = useEmployeeSearch(term, { searchWhenEmpty: true });
  const options: Option[] = (query.data?.rows ?? []).map((e) => ({ value: String(e.id), label: employeeLabel(e.fullName, e.employeeNo) }));
  // The chosen employee is always listed under one label, the one shown in the box: if a search
  // result relabelled it, the box would take the new label as a search, and that search would flip
  // it back, over and over.
  if (chosen && chosen.value === String(value)) {
    const i = options.findIndex((o) => o.value === chosen.value);
    if (i >= 0) options[i] = chosen;
    else options.unshift(chosen);
  }

  return (
    <Select
      searchable
      placeholder="Search name or employee no."
      nothingFoundMessage={query.isFetching ? 'Searching…' : 'No employee found'}
      filter={({ options: all }) => all}
      {...props}
      data={options}
      value={value ? String(value) : null}
      onChange={(v, option) => {
        setChosen(v ? { value: v, label: option.label } : null);
        onChange(v ? Number(v) : null);
      }}
      searchValue={search}
      onSearchChange={setSearch}
    />
  );
}

/** Searchable select of several employees. The value is their ids. */
export function EmployeeMultiPicker({
  value,
  onChange,
  ...props
}: Omit<MultiSelectProps, 'value' | 'onChange' | 'data'> & {
  value: number[];
  onChange: (ids: number[]) => void;
}) {
  const [search, setSearch] = useState('');
  const { query: found, term: debounced } = useEmployeeSearch(search, { searchWhenEmpty: false });
  // The chosen employees, looked up by id so they stay listed whatever is searched.
  const chosen = useQuery({
    queryKey: ['employee-picker', 'ids', value],
    queryFn: () => api<{ rows: EmployeeOption[] }>(`/employees${qs({ ids: value.join(','), pageSize: 200 })}`),
    enabled: value.length > 0,
    placeholderData: keepPreviousData,
  });
  const labels = new Map<string, string>();
  for (const e of [...(chosen.data?.rows ?? []), ...(debounced ? (found.data?.rows ?? []) : [])]) labels.set(String(e.id), employeeLabel(e.fullName, e.employeeNo));
  for (const id of value) if (!labels.has(String(id))) labels.set(String(id), `Employee #${id}`);

  return (
    <MultiSelect
      searchable
      placeholder={value.length ? undefined : 'Search name or employee no.'}
      nothingFoundMessage={debounced ? (found.isFetching ? 'Searching…' : 'No employee found') : undefined}
      filter={({ options: all }) => all}
      {...props}
      data={[...labels].map(([v, label]) => ({ value: v, label }))}
      value={value.map(String)}
      onChange={(v) => onChange(v.map(Number))}
      searchValue={search}
      onSearchChange={setSearch}
    />
  );
}
