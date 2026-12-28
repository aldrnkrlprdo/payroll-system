import { canOpen, scopeEmpty, type DtrScopes, type LoginInput, type Module, type Permission, type SessionUser } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, type ReactNode } from 'react';
import { api, ApiError, post } from './api';

interface Me {
  user: SessionUser;
  permissions: Permission[];
  /** The account's employee is not on timekeeping (fixed days, head office, officer): no DTR Entry. */
  noDtr?: boolean;
  /** The detachments the user uploads and reviews DTR for (by role, or as a detachment's uploader or approver). */
  dtr?: DtrScopes;
}

const NO_DTR: DtrScopes = { upload: [], review: [] };

interface AuthContextValue {
  user: SessionUser | null;
  loading: boolean;
  can: (permission: Permission) => boolean;
  /** Whether the user's role has the module (menu item and page). DTR Entry is closed to staff not on timekeeping. */
  opens: (module: Module) => boolean;
  /** The account's employee is not on timekeeping (fixed days, head office, officer): no DTR to enter. */
  noDtr: boolean;
  /** The detachments the user uploads and reviews DTR for: DTR Upload and DTR Review show only these. */
  dtr: DtrScopes;
  login: (input: LoginInput) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<Me>('/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 5 * 60_000,
  });

  const loginMutation = useMutation({
    mutationFn: (input: LoginInput) => post<Me>('/auth/login', input),
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data);
      // /auth/me also says whether the employee has DTR Entry.
      queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: () => post('/auth/logout'),
    onSettled: () => {
      queryClient.clear();
      queryClient.setQueryData(['me'], null);
    },
  });

  const value: AuthContextValue = {
    user: me.data?.user ?? null,
    loading: me.isPending,
    can: (permission) => me.data?.permissions.includes(permission) ?? false,
    opens: (module) => {
      if (!me.data) return false;
      const dtr = me.data.dtr ?? NO_DTR;
      // DTR Upload and DTR Review open with at least one detachment, by role or by assignment.
      if (module === 'dtrUpload') return !scopeEmpty(dtr.upload);
      if (module === 'dtrReview') return !scopeEmpty(dtr.review);
      return canOpen(me.data.user.role, module) && !(module === 'dtrEntry' && me.data.noDtr);
    },
    noDtr: me.data?.noDtr ?? false,
    dtr: me.data?.dtr ?? NO_DTR,
    login: async (input) => {
      await loginMutation.mutateAsync(input);
    },
    logout: async () => {
      await logoutMutation.mutateAsync();
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
