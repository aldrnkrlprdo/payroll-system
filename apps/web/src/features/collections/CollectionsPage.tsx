import { zodResolver } from '@hookform/resolvers/zod';
import { ActionIcon, Anchor, Badge, Button, FileButton, FileInput, Group, Modal, Paper, Select, SimpleGrid, Stack, Table, Tabs, Text, Textarea, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
  AGING_BUCKET_LABELS,
  AgingBucket,
  COLLECTION_STATUS_LABELS,
  PAYMENT_IMAGE_TYPES,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  PaymentUpdateInput,
  type CollectionStatus,
} from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import type { z } from 'zod';
import { SortTh, TablePager, useTable, type SortValue } from '../../components/DataTable';
import { InfoLabel } from '../../components/InfoLabel';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifySaved } from '../../lib/forms';
import { detachmentOptions, displayDate, peso, todayIso, useReference } from '../../lib/reference';
import type { Receivable } from '../billing/api';

/** A detachment's (store's) outstanding balance and its open statements (SOAs); `detachment` is null for statements without one. */
interface AgingRow {
  clientId: number;
  code: string;
  name: string;
  detachmentId: number | null;
  detachment: string | null;
  buckets: Record<AgingBucket, string>;
  total: string;
  statements: Array<{ id: number; statementNo: string | null; period: string; dueDate: string | null; daysPastDue: number; bucket: AgingBucket; balance: string }>;
}

interface PaymentRow {
  id: number;
  client: { code: string; name: string };
  /** Null on older payments that paid statements of several detachments. */
  detachment: { id: number; name: string } | null;
  receivedDate: string;
  amount: string;
  method: PaymentMethod;
  referenceNo: string | null;
  notes: string | null;
  applied: string;
  allocations: Array<{ statementId: number; statementNo: string | null; amount: string }>;
  /** Images of the payment's proof: a deposit slip, a check, a receipt. */
  attachments: Array<{ id: number; fileName: string; mimeType: string; size: number }>;
}

const IMAGE_ACCEPT = Object.keys(PAYMENT_IMAGE_TYPES).join(',');
/** The upload limit of the API. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const uploadImage = (paymentId: number, file: File) => {
  const body = new FormData();
  body.append('file', file);
  return api(`/payments/${paymentId}/attachments`, { method: 'POST', body });
};

const STATUS_COLORS: Record<CollectionStatus, string> = { UNPAID: 'gray', PARTIAL: 'blue', PAID: 'green', OVERDUE: 'red' };
const cents = (v: string) => Math.round(Number(v || 0) * 100);
/** Who paid: the detachment (store) and its client, or the client alone on older payments. */
const payer = (p: PaymentRow) => (p.detachment ? `${p.client.code} · ${p.detachment.name}` : p.client.code);
const notifyError = (err: unknown) =>
  notifications.show({ color: 'red', title: 'Not saved', message: err instanceof Error ? err.message : 'Something went wrong' });

function PaymentForm({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const reference = useReference();
  const [detachmentId, setDetachmentId] = useState<string | null>(null);
  const [receivedDate, setReceivedDate] = useState(todayIso());
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('CHECK');
  const [referenceNo, setReferenceNo] = useState('');
  const [comment, setComment] = useState('');
  const [alloc, setAlloc] = useState<Record<number, string>>({});
  const [images, setImages] = useState<File[]>([]);
  const tooBig = images.find((f) => f.size > MAX_IMAGE_BYTES);
  const open = useQuery({
    queryKey: ['receivables', 'detachment', detachmentId],
    queryFn: () => api<Receivable[]>(`/collections/statements${qs({ detachmentId })}`),
    enabled: Boolean(detachmentId),
  });

  const applied = Object.values(alloc).reduce((n, v) => n + cents(v), 0);
  // Why the payment can't be recorded yet; null when it can.
  const missing = !detachmentId
    ? 'Choose the detachment / store.'
    : !cents(amount)
      ? 'Enter the amount.'
      : open.data?.length === 0
        ? 'A payment is applied to the detachment’s issued statements. Issue one in Billing first.'
        : !applied
          ? 'Apply the payment to at least one statement.'
          : applied > cents(amount)
            ? 'More is applied than was received.'
            : tooBig
              ? `${tooBig.name} is larger than 10 MB.`
              : null;
  const fillOldestFirst = () => {
    let left = cents(amount);
    const next: Record<number, string> = {};
    for (const s of open.data ?? []) {
      if (left <= 0) break;
      const take = Math.min(left, cents(s.balance));
      next[s.id] = (take / 100).toFixed(2);
      left -= take;
    }
    setAlloc(next);
  };
  const save = useMutation({
    mutationFn: async () => {
      const { id } = await post<{ id: number }>('/payments', {
        detachmentId: Number(detachmentId),
        receivedDate,
        amount,
        method,
        referenceNo: referenceNo || undefined,
        notes: comment.trim() || undefined,
        allocations: Object.entries(alloc)
          .filter(([, v]) => cents(v) > 0)
          .map(([statementId, v]) => ({ statementId: Number(statementId), amount: Number(v).toFixed(2) })),
      });
      // The payment stands even if an image doesn't go through; it can be added from the list.
      const failed: string[] = [];
      for (const file of images) await uploadImage(id, file).catch(() => failed.push(file.name));
      return { failed };
    },
    onSuccess: ({ failed }) => {
      queryClient.invalidateQueries({ queryKey: ['receivables'] });
      queryClient.invalidateQueries({ queryKey: ['aging'] });
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['statements'] });
      notifications.show(
        failed.length
          ? { color: 'yellow', message: `Payment recorded, but ${failed.join(', ')} could not be uploaded. Add it from the payment in the list.` }
          : { color: 'green', message: images.length ? `Payment recorded with ${images.length} image${images.length === 1 ? '' : 's'}` : 'Payment recorded' },
      );
      onDone();
    },
    onError: notifyError,
  });

  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
        <Select
          label="Detachment / store"
          withAsterisk
          searchable
          data={detachmentOptions(reference.data?.detachments ?? [])}
          value={detachmentId}
          onChange={(v) => {
            setDetachmentId(v);
            setAlloc({});
          }}
        />
        <DateInput label="Date received" withAsterisk valueFormat="DD MMM YYYY" value={receivedDate} onChange={(v) => setReceivedDate(v ? String(v).slice(0, 10) : '')} />
        <TextInput label="Amount" withAsterisk placeholder="0.00" value={amount} onChange={(e) => setAmount(e.currentTarget.value)} />
        <Select label="Method" data={PaymentMethod.options.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} value={method} onChange={(v) => v && setMethod(v as PaymentMethod)} allowDeselect={false} />
        <TextInput label="Check / reference no." value={referenceNo} onChange={(e) => setReferenceNo(e.currentTarget.value)} />
        <FileInput
          label={<InfoLabel label="Images" info="Deposit slip, check or receipt (JPG, PNG or WEBP)" />}
          placeholder="Choose images"
          multiple
          clearable
          accept={IMAGE_ACCEPT}
          value={images}
          onChange={setImages}
          error={tooBig ? `${tooBig.name} is larger than 10 MB` : undefined}
        />
      </SimpleGrid>
      <Textarea label="Comment" autosize minRows={2} maxLength={300} value={comment} onChange={(e) => setComment(e.currentTarget.value)} />

      {detachmentId && (
        <Paper withBorder p="sm">
          <Group justify="space-between" mb="xs">
            <Text size="sm" fw={600}>
              Apply to statements
            </Text>
            <Button size="xs" variant="default" disabled={!cents(amount)} onClick={fillOldestFirst}>
              Apply oldest first
            </Button>
          </Group>
          <Table verticalSpacing={4} fz="sm">
            <Table.Tbody>
              {open.data?.map((s) => (
                <Table.Tr key={s.id}>
                  <Table.Td>
                    {s.statementNo} · {s.period.code}
                    <Text size="xs" c="dimmed">
                      due {displayDate(s.dueDate)} · balance {peso(s.balance)}
                    </Text>
                  </Table.Td>
                  <Table.Td w={130}>
                    <TextInput size="xs" placeholder="0.00" value={alloc[s.id] ?? ''} onChange={(e) => {
                        // Read now: the event's target is gone by the time the updater runs.
                        const value = e.currentTarget.value;
                        setAlloc((prev) => ({ ...prev, [s.id]: value }));
                      }} />
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          {open.data?.length === 0 && (
            <Text size="sm" c="dimmed">
              This detachment has no unpaid issued statements.
            </Text>
          )}
          <Text size="xs" c={applied > cents(amount) ? 'red' : 'dimmed'} mt="xs">
            Applied {peso((applied / 100).toFixed(2))} of {peso(amount || '0')}
            {applied < cents(amount) && applied > 0 ? ` · ${peso(((cents(amount) - applied) / 100).toFixed(2))} left unapplied` : ''}
          </Text>
        </Paper>
      )}
      <Group justify="flex-end" wrap="nowrap">
        {missing && (
          <Text size="xs" c="dimmed" ta="right">
            {missing}
          </Text>
        )}
        <Button disabled={Boolean(missing)} loading={save.isPending} onClick={() => save.mutate()}>
          Record payment
        </Button>
      </Group>
    </Stack>
  );
}

type PaymentEditValues = z.input<typeof PaymentUpdateInput>;

function PaymentEditForm({ payment, onDone }: { payment: PaymentRow; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<PaymentEditValues>({
    resolver: zodResolver(PaymentUpdateInput),
    defaultValues: { receivedDate: payment.receivedDate, amount: payment.amount, method: payment.method, referenceNo: payment.referenceNo ?? '', notes: payment.notes ?? '' },
  });
  const save = useMutation({
    mutationFn: (v: PaymentEditValues) => put(`/payments/${payment.id}`, v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['receivables'] });
      notifySaved('Payment updated');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        <Text size="sm">
          {payer(payment)} · applied to {payment.allocations.map((a) => `${a.statementNo} ${peso(a.amount)}`).join(', ')}
        </Text>
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          <Controller
            control={form.control}
            name="receivedDate"
            render={({ field, fieldState }) => (
              <DateInput label="Date received" withAsterisk valueFormat="DD MMM YYYY" value={field.value || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error?.message} />
            )}
          />
          <TextInput label="Amount" withAsterisk {...form.register('amount')} error={errors.amount?.message} />
          <Controller
            control={form.control}
            name="method"
            render={({ field }) => (
              <Select label="Method" allowDeselect={false} data={PaymentMethod.options.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} value={field.value} onChange={(v) => v && field.onChange(v)} />
            )}
          />
          <TextInput label="Check / reference no." {...form.register('referenceNo')} error={errors.referenceNo?.message} />
        </SimpleGrid>
        <Textarea label="Comment" autosize minRows={2} maxLength={300} {...form.register('notes')} error={errors.notes?.message} />
        <Text size="xs" c="dimmed">
          To apply the payment to other statements, delete it and record it again.
        </Text>
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function CollectionsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const [asOf, setAsOf] = useState(todayIso());
  const [opened, { open, close }] = useDisclosure();
  const [editing, setEditing] = useState<PaymentRow | null>(null);
  const aging = useQuery({ queryKey: ['aging', asOf], queryFn: () => api<{ asOf: string; rows: AgingRow[] }>(`/collections/aging${qs({ asOf })}`) });
  const receivables = useQuery({ queryKey: ['receivables', asOf], queryFn: () => api<Receivable[]>(`/collections/statements${qs({ asOf })}`) });
  const payments = useQuery({ queryKey: ['payments'], queryFn: () => api<PaymentRow[]>('/payments') });
  const refreshPayments = () => queryClient.invalidateQueries({ queryKey: ['payments'] });
  const attach = useMutation({
    mutationFn: ({ id, file }: { id: number; file: File }) => {
      if (file.size > MAX_IMAGE_BYTES) throw new Error(`${file.name} is larger than 10 MB`);
      return uploadImage(id, file);
    },
    onSuccess: () => {
      refreshPayments();
      notifySaved('Image added');
    },
    onError: notifyError,
  });
  const detach = useMutation({
    mutationFn: ({ id, attachmentId }: { id: number; attachmentId: number }) => del(`/payments/${id}/attachments/${attachmentId}`),
    onSuccess: refreshPayments,
    onError: notifyError,
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/payments/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['receivables'] });
      queryClient.invalidateQueries({ queryKey: ['aging'] });
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      notifySaved('Payment deleted');
    },
    onError: notifyError,
  });
  const totals = AgingBucket.options.map((b) => (aging.data?.rows ?? []).reduce((n, c) => n + cents(c.buckets[b]), 0));
  // Each client/detachment row sorts with its statements under it.
  const agingTable = useTable(aging.data?.rows, {
    client: (c: AgingRow) => `${c.code} ${c.name}`,
    detachment: (c: AgingRow) => c.detachment,
    soa: (c: AgingRow) => c.statements.length,
    total: (c: AgingRow) => Number(c.total),
    ...(Object.fromEntries(AgingBucket.options.map((b) => [b, (c: AgingRow) => Number(c.buckets[b])])) as Record<AgingBucket, (c: AgingRow) => SortValue>),
  });
  const openTable = useTable(receivables.data, {
    statement: (s) => s.statementNo,
    client: (s) => `${s.client.code} ${s.detachment?.name ?? ''}`,
    due: (s) => s.dueDate,
    amount: (s) => Number(s.totalAmount),
    paid: (s) => Number(s.paid),
    balance: (s) => Number(s.balance),
    status: (s) => COLLECTION_STATUS_LABELS[s.collectionStatus],
  });
  const paymentTable = useTable(payments.data, {
    date: (p) => p.receivedDate,
    payer: (p) => payer(p),
    method: (p) => PAYMENT_METHOD_LABELS[p.method],
    amount: (p) => Number(p.amount),
    applied: (p) => p.allocations.map((a) => a.statementNo).join(', '),
  });

  return (
    <>
      <Group justify="space-between" mb="md">
        <Title order={3}>Collections</Title>
        <Group gap="xs">
          {(can('reports.export') || can('payments.manage')) && (
            <Button component="a" variant="default" href={`/api/collections/report.xlsx${qs({ asOf })}`}>
              Collection report (Excel)
            </Button>
          )}
          {can('payments.manage') && <Button onClick={open}>Record payment</Button>}
        </Group>
      </Group>
      <DateInput label="As of" valueFormat="DD MMM YYYY" w={200} mb="md" value={asOf} onChange={(v) => v && setAsOf(String(v).slice(0, 10))} />

      <Tabs defaultValue="aging">
        <Tabs.List mb="md">
          <Tabs.Tab value="aging">Aging</Tabs.Tab>
          <Tabs.Tab value="open">Open statements</Tabs.Tab>
          <Tabs.Tab value="payments">Payments</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="aging">
          <Paper withBorder p="md">
            <Table.ScrollContainer minWidth={1100}>
              <Table verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <SortTh by="client" {...agingTable.sortProps}>
                      Client
                    </SortTh>
                    <SortTh by="detachment" {...agingTable.sortProps}>
                      Detachment / store
                    </SortTh>
                    <SortTh by="soa" {...agingTable.sortProps}>
                      SOA
                    </SortTh>
                    {AgingBucket.options.map((b) => (
                      <SortTh key={b} by={b} ta="right" {...agingTable.sortProps}>
                        {AGING_BUCKET_LABELS[b]}
                      </SortTh>
                    ))}
                    <SortTh by="total" ta="right" {...agingTable.sortProps}>
                      Outstanding
                    </SortTh>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {agingTable.rows.map((c) => (
                    <Fragment key={`${c.clientId}:${c.detachmentId ?? ''}`}>
                      <Table.Tr fw={600} bg="var(--mantine-color-default-hover)">
                        <Table.Td>
                          {c.code} — {c.name}
                        </Table.Td>
                        <Table.Td>{c.detachment ?? '—'}</Table.Td>
                        <Table.Td c="dimmed" fw={400}>
                          {c.statements.length} {c.statements.length === 1 ? 'SOA' : 'SOAs'}
                        </Table.Td>
                        {AgingBucket.options.map((b) => (
                          <Table.Td key={b} ta="right" c={b !== 'CURRENT' && Number(c.buckets[b]) > 0 ? 'red.8' : undefined}>
                            {Number(c.buckets[b]) ? peso(c.buckets[b]) : '—'}
                          </Table.Td>
                        ))}
                        <Table.Td ta="right" fw={700}>
                          {peso(c.total)}
                        </Table.Td>
                      </Table.Tr>
                      {c.statements.map((s) => (
                        <Table.Tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/billing/statements/${s.id}`)}>
                          <Table.Td />
                          <Table.Td />
                          <Table.Td>
                            {s.statementNo} · {s.period}
                            <Text size="xs" c={s.daysPastDue > 0 ? 'red.8' : 'dimmed'}>
                              due {displayDate(s.dueDate)}
                              {s.daysPastDue > 0 && ` · ${s.daysPastDue} days past due`}
                            </Text>
                          </Table.Td>
                          {AgingBucket.options.map((b) => (
                            <Table.Td key={b} ta="right" fz="sm">
                              {b === s.bucket ? peso(s.balance) : ''}
                            </Table.Td>
                          ))}
                          <Table.Td ta="right" fz="sm">
                            {peso(s.balance)}
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Fragment>
                  ))}
                </Table.Tbody>
                <Table.Tfoot>
                  <Table.Tr fw={700}>
                    <Table.Td colSpan={3}>Total</Table.Td>
                    {totals.map((v, i) => (
                      <Table.Td key={i} ta="right">
                        {peso((v / 100).toFixed(2))}
                      </Table.Td>
                    ))}
                    <Table.Td ta="right">{peso((totals.reduce((a, b) => a + b, 0) / 100).toFixed(2))}</Table.Td>
                  </Table.Tr>
                </Table.Tfoot>
              </Table>
            </Table.ScrollContainer>
            <TablePager {...agingTable.pagerProps} noun="client" />
            {aging.data?.rows.length === 0 && (
              <Text c="dimmed" ta="center" py="lg">
                Nothing outstanding.
              </Text>
            )}
          </Paper>
        </Tabs.Panel>

        <Tabs.Panel value="open">
          <Paper withBorder p="md">
            <Table.ScrollContainer minWidth={900}>
              <Table verticalSpacing="xs" highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <SortTh by="statement" {...openTable.sortProps}>
                      Statement
                    </SortTh>
                    <SortTh by="client" {...openTable.sortProps}>
                      Client / detachment
                    </SortTh>
                    <SortTh by="due" {...openTable.sortProps}>
                      Due
                    </SortTh>
                    <SortTh by="amount" ta="right" {...openTable.sortProps}>
                      Amount
                    </SortTh>
                    <SortTh by="paid" ta="right" {...openTable.sortProps}>
                      Paid
                    </SortTh>
                    <SortTh by="balance" ta="right" {...openTable.sortProps}>
                      Balance
                    </SortTh>
                    <SortTh by="status" {...openTable.sortProps}>
                      Status
                    </SortTh>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {openTable.rows.map((s) => (
                    <Table.Tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/billing/statements/${s.id}`)}>
                      <Table.Td>
                        {s.statementNo}
                        <Text size="xs" c="dimmed">
                          {s.period.code}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        {s.client.code} · {s.detachment?.name}
                      </Table.Td>
                      <Table.Td>
                        {displayDate(s.dueDate)}
                        {s.daysPastDue > 0 && (
                          <Text size="xs" c="red.8">
                            {s.daysPastDue} days past due
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td ta="right">{peso(s.totalAmount)}</Table.Td>
                      <Table.Td ta="right">{peso(s.paid)}</Table.Td>
                      <Table.Td ta="right" fw={600}>
                        {peso(s.balance)}
                      </Table.Td>
                      <Table.Td>
                        <Badge variant="light" color={STATUS_COLORS[s.collectionStatus]}>
                          {COLLECTION_STATUS_LABELS[s.collectionStatus]}
                        </Badge>
                        {s.bucket && s.bucket !== 'CURRENT' && (
                          <Text size="xs" c="dimmed">
                            {AGING_BUCKET_LABELS[s.bucket]}
                          </Text>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            <TablePager {...openTable.pagerProps} noun="statement" />
            {receivables.data?.length === 0 && (
              <Text c="dimmed" ta="center" py="lg">
                No unpaid statements.
              </Text>
            )}
          </Paper>
        </Tabs.Panel>

        <Tabs.Panel value="payments">
          <Paper withBorder p="md">
            <Table.ScrollContainer minWidth={800}>
              <Table verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <SortTh by="date" {...paymentTable.sortProps}>
                      Date
                    </SortTh>
                    <SortTh by="payer" {...paymentTable.sortProps}>
                      Detachment / store
                    </SortTh>
                    <SortTh by="method" {...paymentTable.sortProps}>
                      Method
                    </SortTh>
                    <SortTh by="amount" ta="right" {...paymentTable.sortProps}>
                      Amount
                    </SortTh>
                    <SortTh by="applied" {...paymentTable.sortProps}>
                      Applied to
                    </SortTh>
                    <Table.Th>Images</Table.Th>
                    <Table.Th />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {paymentTable.rows.map((p) => (
                    <Table.Tr key={p.id}>
                      <Table.Td>{displayDate(p.receivedDate)}</Table.Td>
                      <Table.Td>{payer(p)}</Table.Td>
                      <Table.Td>
                        {PAYMENT_METHOD_LABELS[p.method]}
                        {p.referenceNo && (
                          <Text size="xs" c="dimmed">
                            {p.referenceNo}
                          </Text>
                        )}
                        {p.notes && (
                          <Text size="xs" c="dimmed" fs="italic" lineClamp={2} title={p.notes}>
                            {p.notes}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td ta="right">{peso(p.amount)}</Table.Td>
                      <Table.Td>
                        <Text size="sm">{p.allocations.map((a) => `${a.statementNo} ${peso(a.amount)}`).join(', ')}</Text>
                        {cents(p.applied) < cents(p.amount) && (
                          <Text size="xs" c="dimmed">
                            {peso(((cents(p.amount) - cents(p.applied)) / 100).toFixed(2))} unapplied
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          {p.attachments.map((a) => (
                            <Group key={a.id} gap={4} wrap="nowrap">
                              <Anchor href={`/api/payments/${p.id}/attachments/${a.id}`} target="_blank" size="sm" truncate maw={160} title={a.fileName}>
                                {a.fileName}
                              </Anchor>
                              {can('payments.manage') && (
                                <ActionIcon size="xs" variant="subtle" color="red" aria-label={`Remove ${a.fileName}`} onClick={() => detach.mutate({ id: p.id, attachmentId: a.id })}>
                                  ✕
                                </ActionIcon>
                              )}
                            </Group>
                          ))}
                          {can('payments.manage') && (
                            <FileButton accept={IMAGE_ACCEPT} onChange={(file) => file && attach.mutate({ id: p.id, file })}>
                              {(props) => (
                                <Anchor component="button" size="xs" {...props}>
                                  + Add image
                                </Anchor>
                              )}
                            </FileButton>
                          )}
                        </Stack>
                      </Table.Td>
                      <Table.Td w={80}>
                        {can('payments.manage') && (
                          <RowActions
                            edit={{ label: 'Edit payment', onClick: () => setEditing(p) }}
                            remove={{
                              label: 'Delete payment',
                              onClick: () => remove.mutate(p.id),
                              confirm: { title: 'Delete payment', message: `Delete this payment of ${peso(p.amount)}? The statements it paid become unpaid again.` },
                            }}
                          />
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            <TablePager {...paymentTable.pagerProps} noun="payment" />
            {payments.data?.length === 0 && (
              <Text c="dimmed" ta="center" py="lg">
                No payments recorded.
              </Text>
            )}
          </Paper>
        </Tabs.Panel>
      </Tabs>

      <Modal opened={opened} onClose={close} title="Record payment" size="lg">
        <PaymentForm onDone={close} />
      </Modal>
      <Modal opened={editing !== null} onClose={() => setEditing(null)} title="Edit payment" size="lg">
        {editing && <PaymentEditForm payment={editing} onDone={() => setEditing(null)} />}
      </Modal>
    </>
  );
}
