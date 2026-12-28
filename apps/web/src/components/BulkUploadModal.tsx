import { Alert, Badge, Button, FileInput, Group, Modal, Stack, Table, Text } from '@mantine/core';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { notifyError, notifySaved } from '../lib/forms';

interface BulkRow {
  /** The sheet of a workbook with several, e.g. "Detachments". */
  sheet?: string;
  row: number;
  action: 'create' | 'update' | 'unchanged';
  name: string;
  /** What identifies the record besides its name, e.g. the employee ID or client code. */
  key: string | null;
  changes: string[];
  errors: string[];
  warnings: string[];
}

interface BulkResult {
  committed: boolean;
  counts: { create: number; update: number; unchanged: number; errors: number };
  rows: BulkRow[];
}

const ACTIONS = {
  create: { label: 'New', color: 'green' },
  update: { label: 'Update', color: 'blue' },
  unchanged: { label: 'No change', color: 'gray' },
} as const;

export interface BulkUploadProps {
  opened: boolean;
  onClose: () => void;
  title: string;
  intro: ReactNode;
  /** The API path of the template, e.g. "/employees/bulk/template.xlsx"; `?current=1` fills in the records on file. */
  templatePath: string;
  /** The API path the workbook is posted to, with `?commit=0` to check and `?commit=1` to save. */
  uploadPath: string;
  /** What the records are called in the template button, e.g. "employees". */
  noun: string;
  /** Queries to refresh once saved. */
  invalidate: QueryKey[];
}

/** Adds and updates records from a workbook: download the template, upload it, check, then save. */
export function BulkUploadModal({ opened, onClose, title, intro, templatePath, uploadPath, noun, invalidate }: BulkUploadProps) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);

  const send = useMutation({
    mutationFn: (commit: boolean) => {
      const body = new FormData();
      body.append('file', file!);
      return api<BulkResult>(`${uploadPath}?commit=${commit ? 1 : 0}`, { method: 'POST', body });
    },
    onSuccess: (r) => {
      setResult(r);
      if (r.committed) {
        for (const queryKey of invalidate) queryClient.invalidateQueries({ queryKey });
        notifySaved(`${r.counts.create} added, ${r.counts.update} updated`);
        close();
      }
    },
    onError: notifyError,
  });

  const close = () => {
    setFile(null);
    setResult(null);
    onClose();
  };

  const c = result?.counts;
  const shown = result?.rows.filter((r) => r.action !== 'unchanged' || r.errors.length || r.warnings.length) ?? [];

  return (
    <Modal opened={opened} onClose={close} title={title} size="xl">
      <Stack gap="sm">
        <Text size="sm">{intro} Blank cells keep what is on file. The file is checked first; nothing is saved until you confirm.</Text>
        <Group gap="xs">
          <Button component="a" variant="default" size="xs" href={`/api${templatePath}`}>
            Blank template
          </Button>
          <Button component="a" variant="default" size="xs" href={`/api${templatePath}?current=1`}>
            Template with current {noun}
          </Button>
        </Group>
        <Group align="flex-end" gap="xs">
          <FileInput
            label="Workbook (.xlsx)"
            placeholder="Choose file"
            accept=".xlsx"
            clearable
            w={340}
            value={file}
            onChange={(f) => {
              setFile(f);
              setResult(null);
            }}
          />
          <Button variant="default" disabled={!file} loading={send.isPending && !send.variables} onClick={() => send.mutate(false)}>
            Check file
          </Button>
        </Group>

        {result && c && (
          <>
            <Group gap="xs">
              <Badge variant="light" color="green">
                {c.create} new
              </Badge>
              <Badge variant="light" color="blue">
                {c.update} to update
              </Badge>
              <Badge variant="light" color="gray">
                {c.unchanged} no change
              </Badge>
              {c.errors > 0 && (
                <Badge variant="light" color="red">
                  {c.errors} with errors
                </Badge>
              )}
            </Group>
            {c.errors > 0 && (
              <Alert color="red" p="xs">
                Fix the rows with errors in the file and check it again. Nothing is saved while any row has an error.
              </Alert>
            )}
            {shown.length > 0 && (
              <Table.ScrollContainer minWidth={640} mah={380}>
                <Table verticalSpacing={4} fz="sm" stickyHeader>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Row</Table.Th>
                      <Table.Th>Employee</Table.Th>
                      <Table.Th>Action</Table.Th>
                      <Table.Th>Details</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {shown.map((r) => (
                      <Table.Tr key={`${r.sheet}-${r.row}`} bg={r.errors.length ? 'red.0' : undefined}>
                        <Table.Td style={{ whiteSpace: 'nowrap' }}>{r.sheet ? `${r.sheet} ${r.row}` : r.row}</Table.Td>
                        <Table.Td>
                          {r.name || '—'}
                          {r.key && (
                            <Text span size="xs" c="dimmed">
                              {' '}
                              · {r.key}
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <Badge size="sm" variant="light" color={r.errors.length ? 'red' : ACTIONS[r.action].color}>
                            {r.errors.length ? 'Error' : ACTIONS[r.action].label}
                          </Badge>
                        </Table.Td>
                        <Table.Td>
                          {r.errors.map((e) => (
                            <Text key={e} size="xs" c="red">
                              {e}
                            </Text>
                          ))}
                          {r.warnings.map((w) => (
                            <Text key={w} size="xs" c="orange.8">
                              {w}
                            </Text>
                          ))}
                          {r.changes.length > 0 && <Text size="xs">Changes: {r.changes.join(', ')}</Text>}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </>
        )}

        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!result || !c || c.errors > 0 || c.create + c.update === 0}
            loading={send.isPending && send.variables === true}
            onClick={() => send.mutate(true)}
          >
            {c ? `Save ${c.create} new, ${c.update} updated` : 'Save'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
