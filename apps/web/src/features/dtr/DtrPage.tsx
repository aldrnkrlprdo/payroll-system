import { Alert, Badge, Button, FileInput, Group, Modal, Paper, Select, SimpleGrid, Table, Text, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, post, qs } from '../../lib/api';
import { scopeHas } from '@payroll/shared';
import { useAuth } from '../../lib/auth';
import { notifyError, notifySaved } from '../../lib/forms';
import { useReference } from '../../lib/reference';
import { dateTime, PERIOD_STATUS_LABELS, periodLabel, usePeriods, type DtrImportListRow, type UploadResult } from './api';
import { ImportStatusBadge } from './ImportStatusBadge';
import { NewPeriodForm } from '../periods/NewPeriodForm';

function uploadSummary(r: UploadResult): string {
  const errors = r.errorCount ? `${r.errorCount} with errors` : 'no errors';
  const noDtr = r.noDtr?.length ? ` Skipped, executives (paid fixed days, no DTR): ${r.noDtr.join('; ')}.` : '';
  if (r.layout === 'zenHours') {
    const skipped = r.skipped ? ` ${r.skipped} guards without hours were skipped.` : '';
    return `Zen Hours: ${r.rowCount} guards' cut-off hours read, ${errors}.${skipped}${noDtr}`;
  }
  const skipped = r.skipped ? ` ${r.skipped} days not worked were skipped.` : '';
  const leave = r.leave ? ` ${r.leave} days of leave read.` : '';
  return `${r.rowCount} days worked read, ${errors}.${leave}${skipped}${noDtr}`;
}

export function DtrPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { can, dtr } = useAuth();
  const [params, setParams] = useSearchParams();
  const [newPeriodOpened, newPeriod] = useDisclosure();
  const periods = usePeriods();
  const reference = useReference();

  // The period in the URL, else the latest open one.
  const periodId =
    Number(params.get('period')) || periods.data?.find((p) => p.status === 'OPEN')?.id || periods.data?.[0]?.id || null;
  const period = periods.data?.find((p) => p.id === periodId) ?? null;
  const selectPeriod = (id: number) => setParams({ period: String(id) }, { replace: true });

  const [detachmentId, setDetachmentId] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);

  const imports = useQuery({
    queryKey: ['dtr-imports', periodId],
    queryFn: () => api<DtrImportListRow[]>(`/dtr/imports${qs({ periodId })}`),
    enabled: periodId !== null,
  });
  const table = useTable(imports.data, {
    file: (i) => i.originalName,
    detachment: (i) => i.detachment?.name,
    rows: (i) => i.rowCount,
    errors: (i) => i.errorCount,
    status: (i) => i.status,
    uploaded: (i) => i.createdAt,
  });

  const upload = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.append('file', file!);
      return api<UploadResult>(`/dtr/imports${qs({ periodId, detachmentId })}`, { method: 'POST', body });
    },
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['dtr-imports', periodId] });
      notifications.show({ color: r.errorCount ? 'yellow' : 'green', title: 'DTR checked', message: uploadSummary(r) });
      navigate(`/dtr/imports/${r.id}`);
    },
    onError: (err) =>
      notifications.show({ color: 'red', title: 'Not uploaded', message: err instanceof Error ? err.message : 'Something went wrong' }),
  });

  const discard = useMutation({
    mutationFn: (id: number) => post<{ entriesRemoved: number }>(`/dtr/imports/${id}/discard`),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['dtr-imports', periodId] });
      queryClient.invalidateQueries({ queryKey: ['dtr-import'] });
      queryClient.invalidateQueries({ queryKey: ['periods'] });
      notifySaved(r.entriesRemoved ? `Upload discarded and its ${r.entriesRemoved} DTR entries removed.` : 'Upload discarded.');
    },
    onError: notifyError,
  });

  // Detachments grouped by client for the picker.
  const detachmentOptions = Object.values(
    // Only the detachments the user uploads DTR for.
    (reference.data?.detachments ?? []).filter((d) => scopeHas(dtr.upload, d.id)).reduce<Record<string, { group: string; items: Array<{ value: string; label: string }> }>>(
      (groups, d) => {
        const g = (groups[d.client.code] ??= { group: d.client.name, items: [] });
        const name = d.buCode ? `${d.name} (${d.buCode})` : d.name;
        g.items.push({ value: String(d.id), label: d.zenHours ? `${name} · Zen Hours` : name });
        return groups;
      },
      {},
    ),
  );
  // A Zen Hours detachment uploads Zen Hours; the others the OIC/SIC DTR Summary.
  const zenHours = reference.data?.detachments.find((d) => String(d.id) === detachmentId)?.zenHours ?? false;

  return (
    <>
      <Title order={3} mb="md">
        DTR
      </Title>

      <Group align="flex-end" mb="md" gap="sm">
        <Select
          label="Payroll period"
          w={320}
          allowDeselect={false}
          placeholder={periods.data?.length === 0 ? 'No periods yet' : undefined}
          data={(periods.data ?? []).map((p) => ({ value: String(p.id), label: periodLabel(p) }))}
          value={periodId ? String(periodId) : null}
          onChange={(v) => v && selectPeriod(Number(v))}
        />
        {period && (
          <Badge variant="light" color={period.status === 'OPEN' ? 'green' : 'gray'} mb={8}>
            {PERIOD_STATUS_LABELS[period.status]}
          </Badge>
        )}
        {can('payroll.compute') && (
          <Button variant="default" onClick={newPeriod.open}>
            New period
          </Button>
        )}
      </Group>

      {periods.data?.length === 0 && (
        <Paper withBorder p="md">
          <Text c="dimmed">No payroll periods yet. Create the first cut-off to start uploading DTRs.</Text>
        </Paper>
      )}

      {period && (
        <>
          <Paper withBorder p="md" mb="md">
            <Title order={5} mb={4}>
              Upload a DTR
            </Title>
            {zenHours ? (
              <Text size="sm" c="dimmed" mb="sm">
                One file per detachment. This detachment uses Zen Hours: download the template, which is prefilled with the detachment's
                guards, and enter each guard's hours per category (RWD, RWD-OT…) for the whole cut-off, or paste them from the client's billing
                summary. The billing summary itself can also be uploaded as it is. The file is checked first; nothing goes into the DTR until you
                commit.
              </Text>
            ) : (
              <Text size="sm" c="dimmed" mb="sm">
                One file per detachment. Download the DTR Summary template, which is prefilled with the detachment's guards and the
                cut-off dates, fill in each guard's Shift Schedule (Day or Night) and the RG and OT hours per day, and upload it. The file is checked
                first; nothing goes into the DTR until you commit.
              </Text>
            )}
            {period.status !== 'OPEN' ? (
              <Alert color="gray">This period is {PERIOD_STATUS_LABELS[period.status].toLowerCase()}, so DTRs can no longer be uploaded.</Alert>
            ) : (
              <SimpleGrid cols={{ base: 1, md: 3 }} spacing="sm">
                <Select
                  label="Detachment"
                  placeholder="Select the detachment"
                  searchable
                  data={detachmentOptions}
                  value={detachmentId}
                  onChange={setDetachmentId}
                />
                <FileInput
                  label="Filled-in DTR (.xlsx)"
                  placeholder={detachmentId ? 'Choose file' : 'Choose a detachment first'}
                  accept=".xlsx"
                  clearable
                  disabled={!detachmentId}
                  value={file}
                  onChange={setFile}
                />
                <Group align="flex-end" gap="xs">
                  <Button
                    component="a"
                    variant="default"
                    href={detachmentId ? `/api/dtr/template${qs({ periodId, detachmentId })}` : undefined}
                    disabled={!detachmentId}
                  >
                    {zenHours ? 'Download Zen Hours Template' : 'Download OIC Template'}
                  </Button>
                  <Button onClick={() => upload.mutate()} disabled={!detachmentId || !file} loading={upload.isPending}>
                    Upload and check
                  </Button>
                </Group>
              </SimpleGrid>
            )}
          </Paper>

          <Paper withBorder p="md">
            <Title order={5} mb="sm">
              Uploads for {period.code}
            </Title>
            <Table.ScrollContainer minWidth={760}>
              <Table highlightOnHover verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <SortTh by="file" {...table.sortProps}>
                      File
                    </SortTh>
                    <SortTh by="detachment" {...table.sortProps}>
                      Detachment
                    </SortTh>
                    <SortTh by="rows" ta="right" {...table.sortProps}>
                      Rows
                    </SortTh>
                    <SortTh by="errors" ta="right" {...table.sortProps}>
                      Errors
                    </SortTh>
                    <SortTh by="status" {...table.sortProps}>
                      Status
                    </SortTh>
                    <SortTh by="uploaded" {...table.sortProps}>
                      Uploaded
                    </SortTh>
                    <Table.Th />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {table.rows.map((i) => (
                    <Table.Tr key={i.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/dtr/imports/${i.id}`)}>
                      <Table.Td fw={500}>{i.originalName}</Table.Td>
                      <Table.Td>{i.detachment ? `${i.detachment.name}` : '—'}</Table.Td>
                      <Table.Td ta="right">{i.rowCount}</Table.Td>
                      <Table.Td ta="right" c={i.errorCount ? 'red' : undefined}>
                        {i.errorCount}
                      </Table.Td>
                      <Table.Td>
                        <ImportStatusBadge status={i.status} />
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm">{dateTime(i.createdAt)}</Text>
                        <Text size="xs" c="dimmed">
                          {i.uploadedBy}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <RowActions
                          edit={{ label: 'Review upload', onClick: () => navigate(`/dtr/imports/${i.id}`) }}
                          remove={
                            can('dtr.upload')
                              ? {
                                  label: 'Discard upload',
                                  onClick: () => discard.mutate(i.id),
                                  disabled:
                                    i.status === 'DISCARDED'
                                      ? 'Already discarded'
                                      : i.status === 'COMMITTED' && period.status !== 'OPEN' && `The period is ${PERIOD_STATUS_LABELS[period.status].toLowerCase()}, so its DTR can't change`,
                                  confirm: {
                                    title: 'Discard upload',
                                    confirmLabel: 'Discard',
                                    message:
                                      i.status === 'COMMITTED'
                                        ? `Remove the DTR entries of ${i.originalName} from ${period.code}? Upload a corrected file afterwards to replace them. Entries already approved or rejected keep it from being discarded.`
                                        : `Discard ${i.originalName}? Nothing from it is in the DTR.`,
                                  },
                                }
                              : undefined
                          }
                        />
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            <TablePager {...table.pagerProps} noun="upload" />
            {imports.data?.length === 0 && (
              <Text c="dimmed" ta="center" py="lg">
                No DTRs uploaded for this period yet.
              </Text>
            )}
          </Paper>
        </>
      )}

      <Modal opened={newPeriodOpened} onClose={newPeriod.close} title="New payroll period">
        <NewPeriodForm
          onDone={(id) => {
            newPeriod.close();
            selectPeriod(id);
          }}
        />
      </Modal>
    </>
  );
}
