import { z } from 'zod';
import { Role } from './roles.js';

export const LoginInput = z.object({
  username: z.string().trim().min(1, 'Required').max(50),
  password: z.string().min(1, 'Required').max(200),
});
export type LoginInput = z.infer<typeof LoginInput>;

export const PASSWORD_MIN_LENGTH = 10;

export const UserInput = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,50}$/, 'Use 3-50 letters, digits, dots, dashes or underscores'),
  fullName: z.string().trim().min(1, 'Required').max(120),
  role: Role,
  password: z.string().min(PASSWORD_MIN_LENGTH, `At least ${PASSWORD_MIN_LENGTH} characters`).max(200),
  /** The employee the account belongs to, who enters their own DTR on DTR Entry. */
  employeeId: z.number().int().positive().nullable().default(null),
});
export type UserInput = z.infer<typeof UserInput>;

/** The fields of a user that the edit form changes. Passwords are reset separately. */
export const UserEditInput = UserInput.pick({ fullName: true, role: true, employeeId: true });
export type UserEditInput = z.infer<typeof UserEditInput>;

export interface SessionUser {
  id: number;
  username: string;
  fullName: string;
  role: Role;
  /** The employee the account belongs to, if any: whose DTR it enters on DTR Entry. */
  employeeId: number | null;
}
