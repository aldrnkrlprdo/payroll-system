import { Badge, Button, Group, Paper, Select, Table, Text, TextInput, Title } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { EMPLOYMENT_STATUS_LABELS, EmploymentStatus, LICENSE_WARNING_MONTHS, licenseAlert, type EmployeeSort } from '@payroll/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { DEFAULT_PAGE_SIZE, SortTh, TablePager, type Sort } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { notifyError, notifySaved } from '../../lib/forms';
import { displayDate, todayIso, useReference } from '../../lib/reference';
import { BulkUploadModal } from '../../components/BulkUploadModal';
import type { EmployeeList } from './api';
import { StatusBadge } from './StatusBadge';

export function EmployeesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const reference = useReference();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [detachmentId, setDetachmentId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<Sort<EmployeeSort>>({ by: 'employeeNo', dir: 'asc' });
  const [debouncedSearch] = useDebouncedValue(search, 300);
  const [bulkOpen, setBulkOpen] = useState(false);

  const query = useQuery({
    queryKey: ['employees', debouncedSearch, status, detachmentId, sort, page, pageSize],
    queryFn: () =>
      api<EmployeeList>(`/employees${qs({ search: debouncedSearch, status, detachmentId, sort: sort.by, dir: sort.dir, page, pageSize })}`),
    placeholderData: keepPreviousData,
  });

  const canWrite = can('employees.write');
  const remove = useMutation({
    mutationFn: (id: number) => del(`/employees/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['employees'] });
      notifySaved('Employee deleted');
    },
    onError: notifyError,
  });

  const resetPage = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  const sortProps = { sort, onSort: resetPage(setSort) };
  const today = todayIso();

  return (
    <>
      <Group justify="space-between" mb="md">
        <Title order={3}>Employees</Title>
        {can('employees.write') && (
          <Group gap="xs">
            <Button variant="default" onClick={() => setBulkOpen(true)}>
              Bulk upload
            </Button>
            <Button component={Link} to="/employees/new">
              New employee
            </Button>
          </Group>
        )}
      </Group>
      <BulkUploadModal
        opened={bulkOpen}
        onClose={() => setBulkOpen(false)}
        title="Bulk upload employees"
        intro="Each row adds a new employee or, with their Record No. or Employee ID, updates one on file."
        templatePath="/employees/bulk/template.xlsx"
        uploadPath="/employees/bulk"
        noun="employees"
        invalidate={[['employees']]}
      />

      <Paper withBorder p="md">
        <Group mb="md" grow preventGrowOverflow={false} wrap="wrap">
          <TextInput
            placeholder="Search name or employee ID"
            value={search}
            onChange={(e) => resetPage(setSearch)(e.currentTarget.value)}
            miw={220}
          />
          <Select
            placeholder="All statuses"
            clearable
            data={EmploymentStatus.options.map((s) => ({ value: s, label: EMPLOYMENT_STATUS_LABELS[s] }))}
            value={status}
            onChange={resetPage(setStatus)}
            miw={160}
          />
          <Select
            placeholder="All detachments"
            clearable
            searchable
            data={(reference.data?.detachments ?? []).map((d) => ({ value: String(d.id), label: `${d.name} (${d.client.code})` }))}
            value={detachmentId}
            onChange={resetPage(setDetachmentId)}
            miw={200}
          />
        </Group>

        <Table.ScrollContainer minWidth={760}>
          <Table highlightOnHover verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <SortTh by="employeeNo" {...sortProps}>
                  Employee ID
                </SortTh>
                <SortTh by="name" {...sortProps}>
                  Name
                </SortTh>
                <SortTh by="position" {...sortProps}>
                  Position
                </SortTh>
                <SortTh by="detachment" {...sortProps}>
                  Detachment
                </SortTh>
                <SortTh by="dateHired" {...sortProps}>
                  Date hired
                </SortTh>
                <Table.Th>License expiry</Table.Th>
                <SortTh by="status" {...sortProps}>
                  Status
                </SortTh>
                {canWrite && <Table.Th />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {query.data?.rows.map((e) => {
                // A license that has expired, or expires within 3 months, highlights the row.
                const alert = licenseAlert(e.licenseExpiry, today);
                return (
                  <Table.Tr
                    key={e.id}
                    bg={alert === 'EXPIRED' ? 'red.0' : alert === 'EXPIRING' ? 'yellow.0' : undefined}
                    style={{ cursor: 'pointer' }}
                    onClick={() => navigate(`/employees/${e.id}`)}
                  >
                    <Table.Td>{e.employeeNo ?? '—'}</Table.Td>
                    <Table.Td fw={500}>{e.fullName}</Table.Td>
                    <Table.Td>{e.position}</Table.Td>
                    <Table.Td>{e.detachment ? `${e.detachment} (${e.client})` : '—'}</Table.Td>
                    <Table.Td>{displayDate(e.dateHired)}</Table.Td>
                    <Table.Td>
                      <Group gap={6} wrap="nowrap">
                        {displayDate(e.licenseExpiry)}
                        {alert && (
                          <Badge
                            size="xs"
                            variant="light"
                            color={alert === 'EXPIRED' ? 'red' : 'yellow'}
                            title={alert === 'EXPIRED' ? 'The security license has expired' : `The security license expires within ${LICENSE_WARNING_MONTHS} months`}
                          >
                            {alert === 'EXPIRED' ? 'Expired' : 'Expiring'}
                          </Badge>
                        )}
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <StatusBadge status={e.status} />
                    </Table.Td>
                    {canWrite && (
                      <Table.Td>
                        <RowActions
                          edit={{ label: 'Edit employee', onClick: () => navigate(`/employees/${e.id}`) }}
                          remove={{
                            label: 'Delete employee',
                            onClick: () => remove.mutate(e.id),
                            confirm: {
                              title: 'Delete employee',
                              message: `Delete ${e.fullName}? Only an employee added by mistake can be deleted; one with DTR or payroll records is given a status such as Resigned instead.`,
                            },
                          }}
                        />
                      </Table.Td>
                    )}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>

        {query.data && query.data.rows.length === 0 && (
          <Text c="dimmed" ta="center" py="lg">
            No employees match these filters.
          </Text>
        )}

        {query.data ? (
          <TablePager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} onPageSize={resetPage(setPageSize)} noun="employee" />
        ) : (
          <Text size="sm" c="dimmed" mt="md">
            Loading…
          </Text>
        )}
      </Paper>
    </>
  );
}
