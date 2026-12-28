import { Center, Loader, Stack, Text, Title } from '@mantine/core';
import type { Module } from '@payroll/shared';
import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout, NAV, navVisible } from './components/AppLayout';
import { RatesPage } from './features/admin/RatesPage';
import { SettingsPage } from './features/admin/SettingsPage';
import { UsersPage } from './features/admin/UsersPage';
import { LoginPage } from './features/auth/LoginPage';
import { BillingPage } from './features/billing/BillingPage';
import { StatementPage } from './features/billing/StatementPage';
import { ClientDetailPage } from './features/clients/ClientDetailPage';
import { ClientsPage } from './features/clients/ClientsPage';
import { CollectionsPage } from './features/collections/CollectionsPage';
import { DtrEntryPage } from './features/dtr/DtrEntryPage';
import { DtrImportPage } from './features/dtr/DtrImportPage';
import { DtrPage } from './features/dtr/DtrPage';
import { DtrReviewPage } from './features/dtr/DtrReviewPage';
import { EmployeeFormPage } from './features/employees/EmployeeFormPage';
import { EmployeesPage } from './features/employees/EmployeesPage';
import { LeaveSummaryPage } from './features/leave/LeaveSummaryPage';
import { ExpensesPage } from './features/expenses/ExpensesPage';
import { PayrollPage } from './features/payroll/PayrollPage';
import { PeriodsPage } from './features/periods/PeriodsPage';
import { useAuth } from './lib/auth';

// Loaded when opened: the dashboard's charts are a large library the other pages don't need.
const ReportsPage = lazy(() => import('./features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })));

/** Shows the page when the user's role has the module. */
function Guard({ module, children }: { module: Module; children: ReactNode }) {
  const { opens } = useAuth();
  if (!opens(module)) {
    return (
      <Stack gap={4} p="md">
        <Title order={3}>401 · No access</Title>
        <Text c="dimmed">You don't have access to this page. Ask an admin if you need it.</Text>
      </Stack>
    );
  }
  return children;
}

/** The first page in the menu that the user's role can open. */
function Home() {
  const { opens } = useAuth();
  const first = NAV.flatMap((s) => s.items).find((i) => navVisible(i, opens));
  if (first) return <Navigate to={first.to} replace />;
  return (
    <Text c="dimmed" p="md">
      Nothing to show for your role yet.
    </Text>
  );
}

export function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <Center mih="100vh">
        <Loader />
      </Center>
    );
  }
  if (!user) return <LoginPage />;

  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Home />} />
        <Route path="employees" element={<Guard module="employees"><EmployeesPage /></Guard>} />
        <Route path="employees/new" element={<Guard module="employees"><EmployeeFormPage /></Guard>} />
        <Route path="employees/:id" element={<Guard module="employees"><EmployeeFormPage /></Guard>} />
        <Route path="clients" element={<Guard module="clients"><ClientsPage /></Guard>} />
        <Route path="clients/:id" element={<Guard module="clients"><ClientDetailPage /></Guard>} />
        <Route path="dtr" element={<Guard module="dtrUpload"><DtrPage /></Guard>} />
        <Route path="dtr/imports/:id" element={<Guard module="dtrUpload"><DtrImportPage /></Guard>} />
        {/* Any account linked to an employee, for their own DTR: the page says so when it isn't linked. */}
        <Route path="dtr/entry" element={<Guard module="dtrEntry"><DtrEntryPage /></Guard>} />
        <Route path="dtr/review" element={<Guard module="dtrReview"><DtrReviewPage /></Guard>} />
        <Route path="leave" element={<Guard module="leaveSummary"><LeaveSummaryPage /></Guard>} />
        <Route path="periods" element={<Guard module="periods"><PeriodsPage /></Guard>} />
        <Route path="expenses" element={<Guard module="expenses"><ExpensesPage /></Guard>} />
        <Route path="payroll" element={<Guard module="payroll"><PayrollPage /></Guard>} />
        <Route path="billing" element={<Guard module="statements"><BillingPage /></Guard>} />
        <Route path="billing/statements/:id" element={<Guard module="statements"><StatementPage /></Guard>} />
        <Route path="collections" element={<Guard module="collections"><CollectionsPage /></Guard>} />
        <Route path="reports" element={<Guard module="reports"><Suspense fallback={<Center p="xl"><Loader /></Center>}><ReportsPage /></Suspense></Guard>} />
        <Route path="admin/users" element={<Guard module="users"><UsersPage /></Guard>} />
        <Route path="admin/rates" element={<Guard module="rates"><RatesPage /></Guard>} />
        <Route path="admin/settings" element={<Guard module="settings"><SettingsPage /></Guard>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
