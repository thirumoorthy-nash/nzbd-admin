import React, { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import SignIn from './pages/SignIn';
import UsersPage from './pages/UsersPage';
import ActivityPage from './pages/ActivityPage';
import InvoicesPage from './pages/InvoicesPage';
import AdminHeader from './components/AdminHeader';
import { session } from './lib/api';

const AuditPage = lazy(() => import('./pages/AuditPage'));
const ServerPage = lazy(() => import('./pages/ServerPage'));

const RequireAdmin: React.FC<{ children: React.ReactNode }> = ({ children }) =>
  session.getToken() ? <>{children}</> : <Navigate to="/login" replace />;

const App: React.FC = () => (
  <Routes>
    <Route path="/login" element={<SignIn />} />
    <Route
      path="/users"
      element={
        <RequireAdmin>
          <AdminHeader />
          <UsersPage />
        </RequireAdmin>
      }
    />
    <Route
      path="/activity"
      element={
        <RequireAdmin>
          <AdminHeader />
          <ActivityPage />
        </RequireAdmin>
      }
    />
    <Route
      path="/invoices"
      element={
        <RequireAdmin>
          <AdminHeader />
          <InvoicesPage />
        </RequireAdmin>
      }
    />
    <Route
      path="/server"
      element={
        <RequireAdmin>
          <AdminHeader />
          <Suspense fallback={null}><ServerPage /></Suspense>
        </RequireAdmin>
      }
    />
    <Route path="/audit" element={
      <RequireAdmin>
        <AdminHeader />
        <Suspense fallback={null}><AuditPage /></Suspense>
      </RequireAdmin>
    } />
    <Route path="*" element={<Navigate to="/users" replace />} />
  </Routes>
);

export default App;
