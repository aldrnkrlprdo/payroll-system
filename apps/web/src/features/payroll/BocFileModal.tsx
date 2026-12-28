import { Alert, Anchor, Button, Group, Modal, NumberInput, ScrollArea, Stack, Table, Text } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { api, qs } from '../../lib/api';
import { displayDate, peso, todayIso } from '../../lib/reference';

interface BocPreview {
  runStatus: 'DRAFT' | 'FINAL';
  creditDate: string;
  missingSettings: string[];
  fileName: string | null;
  count: number;
  total: string;
  skipped: Array<{ employeeNo: string | null; name: string; netPay: string; reason: string }>;
}

/** Downloads a run's Bank of Commerce payroll upload file, after showing who it credits and who it leaves out. */
export function BocFileModal({ runId, opened, onClose }: { runId: number; opened: boolean; onClose: () => void }) {
  const [batch, setBatch] = useState(1);
  const [uploadDate, setUploadDate] = useState(todayIso());
  const query = qs({ runId, batch, uploadDate });
  const preview = useQuery({ queryKey: ['boc-payroll', query], queryFn: () => api<BocPreview>(`/reports/boc-payroll${query}`), enabled: opened && batch >= 1 && batch <= 999 && !!uploadDate });
  const p = preview.data;
  const skipped = useTable(p?.skipped, { employee: (s) => s.name, netPay: (s) => Number(s.netPay), reason: (s) => s.reason });
  const ready = !!p && !p.missingSettings.length && p.count > 0;

  return (
    <Modal opened={opened} onClose={onClose} title="BOC payroll file" size="lg">
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          The Bank of Commerce payroll upload file: net pay credited to each employee's BOC account on the pay date. The bank rejects a batch number used twice in a day. Upload the .txt file to the bank.
        </Text>
        <Group grow align="flex-start">
          <NumberInput label="Batch number" min={1} max={999} allowDecimal={false} value={batch} onChange={(v) => setBatch(Number(v))} />
          <DateInput label="Upload date" valueFormat="DD MMM YYYY" value={uploadDate || null} onChange={(v) => setUploadDate(v ? String(v).slice(0, 10) : '')} />
        </Group>
        {preview.isError && <Alert color="red">{preview.error.message}</Alert>}
        {p && (
          <>
            {p.runStatus === 'DRAFT' && <Alert color="yellow">This payroll is still a draft. Upload the file of the finalized payroll.</Alert>}
            {p.missingSettings.length > 0 && (
              <Alert color="red">
                Enter {p.missingSettings.join(' and ')} in{' '}
                <Anchor component={Link} to="/admin/settings" inherit>
                  Settings
                </Anchor>{' '}
                first.
              </Alert>
            )}
            <Text size="sm">
              <b>{p.count}</b> employees, total <b>{peso(p.total)}</b>, credited on {displayDate(p.creditDate)}
              {p.fileName && (
                <>
                  {' '}
                  as <b>{p.fileName}</b>
                </>
              )}
              .
            </Text>
            {p.skipped.length > 0 && (
              <>
                <Text size="sm" c="orange">
                  Not in the file ({p.skipped.length}), to be paid another way or after fixing their bank account:
                </Text>
                <ScrollArea.Autosize mah={240}>
                  <Table striped fz="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <SortTh by="employee" {...skipped.sortProps}>
                          Employee
                        </SortTh>
                        <SortTh by="netPay" ta="right" {...skipped.sortProps}>
                          Net pay
                        </SortTh>
                        <SortTh by="reason" {...skipped.sortProps}>
                          Reason
                        </SortTh>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {skipped.rows.map((s, i) => (
                        <Table.Tr key={i}>
                          <Table.Td>
                            {s.name}
                            {s.employeeNo && ` (${s.employeeNo})`}
                          </Table.Td>
                          <Table.Td ta="right">{peso(s.netPay)}</Table.Td>
                          <Table.Td>{s.reason}</Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </ScrollArea.Autosize>
                <TablePager {...skipped.pagerProps} noun="employee" />
              </>
            )}
          </>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Close
          </Button>
          <Button component="a" href={ready ? `/api/reports/boc-payroll.txt${query}` : undefined} disabled={!ready} loading={preview.isFetching}>
            Upload file (.txt)
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
