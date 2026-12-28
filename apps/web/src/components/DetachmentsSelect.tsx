import { MultiSelect, type MultiSelectProps } from '@mantine/core';
import { detachmentOptions, useReference } from '../lib/reference';

/** Picks one or more detachments; the value is their ids. `extra` lists picked ones the active list lacks. */
export function DetachmentsSelect({
  value,
  onChange,
  extra = [],
  ...props
}: Omit<MultiSelectProps, 'value' | 'onChange' | 'data'> & {
  value: number[];
  onChange: (ids: number[]) => void;
  extra?: Array<{ id: number; name: string }>;
}) {
  const reference = useReference();
  const options = detachmentOptions(reference.data?.detachments ?? []);
  const listed = new Set(options.flatMap((g) => g.items.map((o) => o.value)));
  const missing = extra.filter((d) => !listed.has(String(d.id)));
  if (missing.length) options.push({ group: 'Inactive', items: missing.map((d) => ({ value: String(d.id), label: d.name })) });
  return (
    <MultiSelect
      searchable
      clearable
      hidePickedOptions
      placeholder={value.length ? undefined : 'Pick detachments'}
      {...props}
      data={options}
      value={value.map(String)}
      onChange={(v) => onChange(v.map(Number))}
    />
  );
}
