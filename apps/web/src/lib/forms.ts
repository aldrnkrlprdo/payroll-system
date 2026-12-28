import { notifications } from '@mantine/notifications';
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiError } from './api';

/** Shows server validation errors on the matching fields, and anything else as a notification. */
export function handleSaveError<T extends FieldValues>(err: unknown, setError?: UseFormSetError<T>) {
  if (err instanceof ApiError && err.details?.length && setError) {
    for (const issue of err.details) setError(issue.path as Path<T>, { message: issue.message });
  }
  notifications.show({
    color: 'red',
    title: 'Not saved',
    message: err instanceof Error ? err.message : 'Something went wrong',
  });
}

/** A refused action that isn't a form, e.g. a delete the server won't allow. */
export function notifyError(err: unknown) {
  notifications.show({ color: 'red', title: 'Not done', message: err instanceof Error ? err.message : 'Something went wrong' });
}

export function notifySaved(message = 'Saved') {
  notifications.show({ color: 'green', message });
}
