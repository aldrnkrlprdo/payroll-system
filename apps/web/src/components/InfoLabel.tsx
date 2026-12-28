import { Tooltip } from '@mantine/core';
import type { ReactNode } from 'react';

// Tabler "info-circle" outline, drawn inline like the icons in RowActions.
function InfoIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0" />
      <path d="M12 9h.01" />
      <path d="M11 12h1v4h1" />
    </svg>
  );
}

/**
 * A field label with an "i" icon after it that shows `info` on hover (or focus, or tap), in place
 * of a description under the label. Just the label when there is no info.
 */
export function InfoLabel({ label, info }: { label: ReactNode; info?: ReactNode }) {
  if (!info) return <>{label}</>;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {label}
      <Tooltip label={info} multiline maw={320} withArrow events={{ hover: true, focus: true, touch: true }}>
        <span
          role="img"
          aria-label={typeof info === 'string' ? info : 'More information'}
          tabIndex={0}
          // Inside a label, a click would otherwise toggle a switch or focus the input.
          onClick={(e) => e.preventDefault()}
          style={{ display: 'inline-flex', color: 'var(--mantine-color-dimmed)', cursor: 'help' }}
        >
          <InfoIcon />
        </span>
      </Tooltip>
    </span>
  );
}
