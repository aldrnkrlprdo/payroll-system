import { ROLE_LABELS, type Module } from '@payroll/shared';
import { Fragment, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { PageHistoryPanel, usePageHistory } from './PageHistoryPanel';

interface NavItem {
  to: string;
  label: string;
  /** Shown to roles with this module (ROLE_MODULES). */
  module: Module;
}

/** Whether the menu shows an item to the user. */
export const navVisible = (item: NavItem, opens: (m: Module) => boolean) => opens(item.module);

export const NAV: Array<{ section: string; items: NavItem[] }> = [
  {
    section: 'Masterfiles',
    items: [
      { to: '/employees', label: 'Employees', module: 'employees' },
      { to: '/clients', label: 'Clients', module: 'clients' },
    ],
  },
  {
    section: 'Timekeeping',
    items: [
      { to: '/dtr/entry', label: 'DTR Entry', module: 'dtrEntry' },
      { to: '/dtr', label: 'DTR Upload', module: 'dtrUpload' },
      { to: '/dtr/review', label: 'DTR Review', module: 'dtrReview' },
      { to: '/leave', label: 'Leave Summary', module: 'leaveSummary' },
    ],
  },
  {
    section: 'Payroll',
    items: [
      { to: '/periods', label: 'Periods', module: 'periods' },
      { to: '/expenses', label: 'Expenses', module: 'expenses' },
      { to: '/payroll', label: 'Payroll', module: 'payroll' },
    ],
  },
  {
    section: 'Billing',
    items: [
      { to: '/billing', label: 'Statements', module: 'statements' },
      { to: '/collections', label: 'Collections', module: 'collections' },
    ],
  },
  {
    section: 'Reports',
    items: [{ to: '/reports', label: 'Reports', module: 'reports' }],
  },
  {
    section: 'Administration',
    items: [
      { to: '/admin/users', label: 'Users', module: 'users' },
      { to: '/admin/rates', label: 'Rates & Holidays', module: 'rates' },
      { to: '/admin/settings', label: 'Settings', module: 'settings' },
    ],
  },
];

export function AppLayout() {
  const { user, opens, logout } = useAuth();
  const page = usePageHistory();
  // The history panel opens with the app; closing it hides it until the next load.
  const [historyOpen, setHistoryOpen] = useState(true);
  const showHistory = historyOpen && page !== null;

  return (
    <div className={showHistory ? 'shell shell--history' : 'shell'}>
      <aside className="sidebar">
        <Link to="/" className="brand">
          <img className="brand__logo" src="/icon-192.png" alt="" width={32} height={32} />
          <span className="brand__text">
            Payroll
            <span className="brand__sub">System</span>
          </span>
        </Link>
        <nav className="sidenav" aria-label="Main">
          {NAV.map(({ section, items }) => {
            const visible = items.filter((i) => navVisible(i, opens));
            if (!visible.length) return null;
            return (
              <Fragment key={section}>
                <span className="sidenav__section">{section}</span>
                {visible.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.to === '/dtr'} className="sidenav__link">
                    {item.label}
                  </NavLink>
                ))}
              </Fragment>
            );
          })}
        </nav>
        <div className="sidebar__foot">
          {user && (
            <p className="sidebar__user">
              {user.fullName}
              <span className="sidebar__role">{ROLE_LABELS[user.role]}</span>
            </p>
          )}
          <button type="button" className="btn-ghost" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="content">
        <Outlet />
      </main>
      {showHistory && <PageHistoryPanel page={page} onClose={() => setHistoryOpen(false)} />}
      {page && !historyOpen && (
        <button type="button" className="history-toggle" onClick={() => setHistoryOpen(true)}>
          History
        </button>
      )}
    </div>
  );
}
