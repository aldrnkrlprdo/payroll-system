import { HttpError } from '../core/http/index.js';

/** Who is deciding: the signed-in user and the employee their account is linked to. */
export interface Decider {
  id: number;
  employeeId: number | null;
}

/** A shift or leave and who entered it: the employee it is for, and the DTR upload it came from. */
export interface Entered {
  employeeId: number;
  import?: { uploadedBy: number } | null;
}

/**
 * Whether a shift or leave is the decider's own data entry: their own DTR (entered on DTR Entry, or
 * uploaded for them), or one from a DTR upload they made. Nobody approves their own entry.
 */
export const isOwnEntry = (row: Entered, user: Decider) =>
  (user.employeeId !== null && row.employeeId === user.employeeId) || row.import?.uploadedBy === user.id;

/** Refuses a decision on any of the decider's own entries; someone else has to decide them. */
export function assertNotOwnEntries(rows: readonly Entered[], user: Decider, what: string) {
  const own = rows.filter((r) => isOwnEntry(r, user)).length;
  if (own) {
    throw new HttpError(
      403,
      `${own} of the selected ${what} ${own === 1 ? 'is' : 'are'} your own data entry (your own DTR, or from a DTR upload you made). Another approver has to decide ${own === 1 ? 'it' : 'them'}.`,
    );
  }
}
