import { ActionIcon, Group, Text, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import type { ReactNode, SVGProps } from 'react';

// Outline icons in the Tabler style (24×24, 2px stroke), drawn inline so no icon package is needed.
function Icon(props: SVGProps<SVGSVGElement>) {
  return <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props} />;
}

export function EditIcon() {
  return (
    <Icon>
      <path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4" />
      <path d="M13.5 6.5l4 4" />
    </Icon>
  );
}

export function DeleteIcon() {
  return (
    <Icon>
      <path d="M4 7h16" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12" />
      <path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3" />
    </Icon>
  );
}

interface Action {
  onClick: () => void;
  /** Tooltip and accessible name, e.g. "Edit holiday". */
  label?: string;
  /** Greys the icon out; the reason shows in its tooltip. */
  disabled?: string | false | null;
}

interface DeleteAction extends Action {
  /** Asked before onClick runs. */
  confirm: { title: string; message: ReactNode; confirmLabel?: string };
}

function RowIcon({ action, label, color, children }: { action: Action; label: string; color: string; children: ReactNode }) {
  return (
    <Tooltip label={action.disabled || label} openDelay={300} multiline maw={260}>
      {/* data-disabled instead of disabled, so the tooltip with the reason still shows on hover. */}
      <ActionIcon variant="subtle" color={color} aria-label={label} data-disabled={action.disabled ? true : undefined} onClick={action.disabled ? undefined : action.onClick}>
        {children}
      </ActionIcon>
    </Tooltip>
  );
}

/**
 * Edit and delete icons for the last cell of a table row. Leave an action out to hide its icon,
 * e.g. when the user may not change the record. Clicks don't reach the row, which may open the
 * record itself.
 */
export function RowActions({ edit, remove }: { edit?: Action; remove?: DeleteAction }) {
  const confirmRemove = () =>
    remove &&
    modals.openConfirmModal({
      title: remove.confirm.title,
      children: <Text size="sm">{remove.confirm.message}</Text>,
      labels: { confirm: remove.confirm.confirmLabel ?? 'Delete', cancel: 'Cancel' },
      confirmProps: { color: 'red' },
      onConfirm: remove.onClick,
    });

  return (
    <Group gap={2} justify="flex-end" wrap="nowrap" onClick={(e) => e.stopPropagation()}>
      {edit && (
        <RowIcon action={edit} label={edit.label ?? 'Edit'} color="gray">
          <EditIcon />
        </RowIcon>
      )}
      {remove && (
        <RowIcon action={{ ...remove, onClick: confirmRemove }} label={remove.label ?? 'Delete'} color="red">
          <DeleteIcon />
        </RowIcon>
      )}
    </Group>
  );
}
