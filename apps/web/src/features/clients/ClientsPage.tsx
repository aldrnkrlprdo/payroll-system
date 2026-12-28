import { Badge, Button, Group, Modal, Paper, Table, Text, Title } from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BulkUploadModal } from '../../components/BulkUploadModal';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { notifyError, notifySaved } from '../../lib/forms';
import type { ClientListRow } from './api';
import { ClientForm } from './ClientForm';

export function ClientsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const canWrite = can('clients.write');
  // undefined: the form is closed; null: adding a client.
  const [editing, setEditing] = useState<ClientListRow | null | undefined>(undefined);
  const [bulkOpen, setBulkOpen] = useState(false);
  const clients = useQuery({ queryKey: ['clients'], queryFn: () => api<ClientListRow[]>('/clients') });
  const table = useTable(
    clients.data,
    { code: (c) => c.code, name: (c) => c.name, detachments: (c) => c.activeDetachments, terms: (c) => c.paymentTermsDays, status: (c) => (c.isActive ? 'Active' : 'Inactive') },
    { by: 'code', dir: 'asc' },
  );
  const remove = useMutation({
    mutationFn: (id: number) => del(`/clients/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      queryClient.invalidateQueries({ queryKey: ['reference'] });
      notifySaved('Client deleted');
    },
    onError: notifyError,
  });

  return (
    <>
      <Group justify="space-between" mb="md">
        <Title order={3}>Clients</Title>
        {canWrite && (
          <Group gap="xs">
            <Button variant="default" onClick={() => setBulkOpen(true)}>
              Bulk upload
            </Button>
            <Button onClick={() => setEditing(null)}>New client</Button>
          </Group>
        )}
      </Group>
      <BulkUploadModal
        opened={bulkOpen}
        onClose={() => setBulkOpen(false)}
        title="Bulk upload clients and detachments"
        intro="The workbook has a Clients and a Detachments sheet. Each row adds a new record or, with its Record No. (or client Code; detachment Client code and Name), updates one on file."
        templatePath="/clients/bulk/template.xlsx"
        uploadPath="/clients/bulk"
        noun="clients"
        invalidate={[['clients'], ['client'], ['reference']]}
      />
      <Paper withBorder p="md">
        <Table.ScrollContainer minWidth={560}>
          <Table highlightOnHover verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <SortTh by="code" {...table.sortProps}>
                  Code
                </SortTh>
                <SortTh by="name" {...table.sortProps}>
                  Name
                </SortTh>
                <SortTh by="detachments" ta="right" {...table.sortProps}>
                  Detachments
                </SortTh>
                <SortTh by="terms" {...table.sortProps}>
                  Terms
                </SortTh>
                <SortTh by="status" {...table.sortProps}>
                  Status
                </SortTh>
                {canWrite && <Table.Th />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {table.rows.map((c) => (
                <Table.Tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/clients/${c.id}`)}>
                  <Table.Td fw={600}>{c.code}</Table.Td>
                  <Table.Td>{c.name}</Table.Td>
                  <Table.Td ta="right">{c.activeDetachments}</Table.Td>
                  <Table.Td>{c.paymentTermsDays} days</Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={c.isActive ? 'green' : 'gray'}>
                      {c.isActive ? 'Active' : 'Inactive'}
                    </Badge>
                  </Table.Td>
                  {canWrite && (
                    <Table.Td>
                      <RowActions
                        edit={{ label: 'Edit client', onClick: () => setEditing(c) }}
                        remove={{
                          label: 'Delete client',
                          onClick: () => remove.mutate(c.id),
                          confirm: {
                            title: 'Delete client',
                            message: `Delete ${c.code} · ${c.name} and its billing rates? A client with detachments, statements or payments can't be deleted; mark it inactive instead.`,
                          },
                        }}
                      />
                    </Table.Td>
                  )}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        <TablePager {...table.pagerProps} noun="client" />
        {clients.data?.length === 0 && (
          <Text c="dimmed" ta="center" py="lg">
            No clients yet.
          </Text>
        )}
      </Paper>

      <Modal opened={editing !== undefined} onClose={() => setEditing(undefined)} title={editing ? 'Edit client' : 'New client'} size="lg">
        {editing !== undefined && (
          <ClientForm
            client={editing ?? undefined}
            onDone={(c) => {
              setEditing(undefined);
              if (!editing) navigate(`/clients/${c.id}`);
            }}
          />
        )}
      </Modal>
    </>
  );
}
