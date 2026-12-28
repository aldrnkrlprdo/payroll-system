import { ActionIcon, Button, Loader, ScrollArea, Stack, Text } from '@mantine/core';
import { HISTORY_SCOPES, type HistoryEntry, type HistoryPage, type HistoryScope } from '@payroll/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { matchPath, useLocation } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateTime } from '../lib/reference';

/** Pages with a history, most specific first. `:id` on a detail page narrows it to that record. */
const PAGES: Array<{ path: string; scope: HistoryScope; title: string }> = [
  { path: '/employees/:id', scope: 'employees', title: 'Employee' },
  { path: '/employees', scope: 'employees', title: 'Employees' },
  { path: '/clients/:id', scope: 'clients', title: 'Client' },
  { path: '/clients', scope: 'clients', title: 'Clients' },
  { path: '/dtr/imports/:id', scope: 'dtrUpload', title: 'DTR upload' },
  { path: '/dtr/review', scope: 'dtrReview', title: 'DTR review' },
  { path: '/dtr/entry', scope: 'dtrReview', title: 'DTR Entry' },
  { path: '/dtr', scope: 'dtrUpload', title: 'DTR upload' },
  { path: '/periods', scope: 'periods', title: 'Periods' },
  { path: '/expenses', scope: 'expenses', title: 'Expenses' },
  { path: '/payroll', scope: 'payroll', title: 'Payroll' },
  { path: '/billing/statements/:id', scope: 'billing', title: 'Statement' },
  { path: '/billing', scope: 'billing', title: 'Statements' },
  { path: '/collections', scope: 'collections', title: 'Collections' },
  { path: '/admin/users', scope: 'users', title: 'Users' },
  { path: '/admin/rates', scope: 'rates', title: 'Rates & holidays' },
  { path: '/admin/settings', scope: 'settings', title: 'Settings' },
];

/** The current page's history, if it has one the user may see. */
export function usePageHistory() {
  const { pathname } = useLocation();
  const { can } = useAuth();
  for (const page of PAGES) {
    const match = matchPath(page.path, pathname);
    if (!match) continue;
    if (!HISTORY_SCOPES[page.scope].permissions.some(can)) return null;
    // "/employees/new" is the list's history, not a record's.
    const id = Number(match.params.id);
    return { scope: page.scope, title: page.title, subjectId: Number.isInteger(id) && id > 0 ? id : undefined };
  }
  return null;
}

/**
 * A short value, such as a masked account number, is never split across lines; a long one wraps.
 * A masked number ("********0017") is spaced out a little so its asterisks read evenly.
 */
function valueStyle(value: string | null) {
  const v = value ?? '';
  return {
    ...(v.length <= 32 ? { whiteSpace: 'nowrap' as const } : {}),
    ...(/^\*{2,}\S{0,4}/.test(v) ? { letterSpacing: '0.5px' } : {}),
  };
}

function Entry({ e }: { e: HistoryEntry }) {
  return (
    <div className="history__entry">
      <Text size="sm" fw={600}>
        {e.label}
        {e.subject && (
          <Text span size="sm" fw={400}>
            {' '}
            · {e.subject}
          </Text>
        )}
      </Text>
      {e.period && (
        <Text size="xs" fw={500}>
          Period {e.period}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        {e.user ?? 'System'} · {dateTime(e.at)}
      </Text>
      {e.note && <Text size="xs">{e.note}</Text>}
      {e.changes.length > 0 && (
        <ul className="history__changes">
          {e.changes.map((c) => (
            <li key={c.field}>
              <Text span size="xs" fw={500}>
                {c.field}:
              </Text>{' '}
              <Text span size="xs" c="dimmed" td="line-through" style={valueStyle(c.before)}>
                {c.before ?? '—'}
              </Text>{' '}
              <Text span size="xs" style={valueStyle(c.after)}>
                → {c.after ?? '—'}
              </Text>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What was done on the current page, newest first. */
export function PageHistoryPanel({ page, onClose }: { page: NonNullable<ReturnType<typeof usePageHistory>>; onClose: () => void }) {
  const history = useInfiniteQuery({
    queryKey: ['history', page.scope, page.subjectId],
    queryFn: ({ pageParam }) => api<HistoryPage>(`/history${qs({ scope: page.scope, subjectId: page.subjectId, before: pageParam })}`),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const entries = history.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <aside className="history" aria-label="Page history">
      <div className="history__head">
        <div>
          <Text fw={700}>History</Text>
          <Text size="xs" c="dimmed">
            {page.title}
          </Text>
        </div>
        <ActionIcon variant="subtle" color="gray" aria-label="Close history" onClick={onClose}>
          ✕
        </ActionIcon>
      </div>
      <ScrollArea className="history__body" type="auto">
        <Stack gap={0}>
          {entries.map((e) => (
            <Entry key={e.id} e={e} />
          ))}
          {history.isLoading && <Loader size="sm" m="md" />}
          {history.isError && (
            <Text size="sm" c="red" p="md">
              Could not load the history.
            </Text>
          )}
          {history.isSuccess && entries.length === 0 && (
            <Text size="sm" c="dimmed" p="md">
              Nothing recorded on this page yet.
            </Text>
          )}
          {history.hasNextPage && (
            <Button variant="subtle" size="xs" m="sm" loading={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
              Show older
            </Button>
          )}
        </Stack>
      </ScrollArea>
    </aside>
  );
}
