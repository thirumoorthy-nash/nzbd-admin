import React, { lazy, Suspense, useEffect } from 'react';
import { Alert } from '@mui/material';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import SignIn from './pages/SignIn';
import UsersPage from './pages/UsersPage';
import AdminHeader from './components/AdminHeader';
import PageLayout from './components/ui/PageLayout';
import { refreshAdmin, session } from './lib/api';
import { useAdmin } from './lib/useAdmin';

const UserPage = lazy(() => import('./pages/UserPage'));
const SupportPage = lazy(() => import('./pages/SupportPage'));
const ActivityPage = lazy(() => import('./pages/ActivityPage'));
const InvoicesPage = lazy(() => import('./pages/InvoicesPage'));
const AuditPage = lazy(() => import('./pages/AuditPage'));
const ServerPage = lazy(() => import('./pages/ServerPage'));
const NoticePage = lazy(() => import('./pages/NoticePage'));
const TeamPage = lazy(() => import('./pages/TeamPage'));
const SecurityPage = lazy(() => import('./pages/SecurityPage'));

const AdminShell: React.FC = () => {
  const signedIn = Boolean(session.getToken());
  useEffect(() => {
    // The role may have changed since this tab signed in
    if (signedIn) refreshAdmin().catch(() => undefined);
  }, [signedIn]);
  if (!signedIn) return <Navigate to="/login" replace />;
  return (
    <>
      <AdminHeader />
      <Suspense fallback={null}><Outlet /></Suspense>
    </>
  );
};

const Allowed: React.FC<{ permission: string; children: React.ReactNode }> = ({ permission, children }) => {
  const { admin, can } = useAdmin();
  // A session saved before roles existed has no list until it refreshes
  if (!admin?.permissions) return null;
  if (admin.mfa_required) return <Navigate to="/security" replace />;
  if (can(permission)) return <>{children}</>;
  return (
    <PageLayout title="No access" description="Your admin role does not include this page.">
      <Alert severity="info">Ask an owner if you need it.</Alert>
    </PageLayout>
  );
};

const PAGES: [string, string, React.ReactNode][] = [
  ['/users', 'users.read', <UsersPage />],
  ['/users/:userId', 'users.read', <UserPage />],
  ['/support', 'support.read', <SupportPage />],
  ['/activity', 'activity.read', <ActivityPage />],
  ['/invoices', 'invoices.read', <InvoicesPage />],
  ['/server', 'server.read', <ServerPage />],
  ['/notice', 'announcements.write', <NoticePage />],
  ['/team', 'team.manage', <TeamPage />],
  ['/audit', 'audit.read', <AuditPage />],
];

const App: React.FC = () => (
  <Routes>
    <Route path="/login" element={<SignIn />} />
    <Route element={<AdminShell />}>
      {PAGES.map(([path, permission, page]) => (
        <Route key={path} path={path} element={<Allowed permission={permission}>{page}</Allowed>} />
      ))}
      <Route path="/security" element={<SecurityPage />} />
    </Route>
    <Route path="*" element={<Navigate to="/users" replace />} />
  </Routes>
);

export default App;
