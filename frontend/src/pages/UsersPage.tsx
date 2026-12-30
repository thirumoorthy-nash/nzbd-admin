import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { FilterToggle, RefreshButton, SearchField, TableMessage, ToneChip, Toolbar } from '../components/ui/controls';
import PageLayout from '../components/ui/PageLayout';
import { AdminUser, fetchUserPage, getErrorMessage, setUserActive, type UserPage, type UserStatusFilter } from '../lib/api';
import { useAdmin } from '../lib/useAdmin';
import { useDebounced } from '../lib/useDebounced';
import { formatDateTime, fullName } from '../lib/users';
import { cardSx, tokens } from '../theme';

const nowrapSx = { whiteSpace: 'nowrap' };
const secondarySx = { fontSize: '0.8rem', color: tokens.inkMuted };

// Re-fetch in the background so online indicators stay current
const ONLINE_REFRESH_MS = 60_000;

const formatDate = (value?: string | null) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

const UsersPage: React.FC = () => {
  const { can } = useAdmin();
  const [data, setData] = useState<UserPage | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<UserStatusFilter>('all');
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [confirmUser, setConfirmUser] = useState<AdminUser | null>(null);
  const [activateUser, setActivateUser] = useState<AdminUser | null>(null);

  const q = useDebounced(searchTerm.trim());
  const request = useRef<AbortController | null>(null);
  const loadUsers = useCallback(async (isRefresh = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (isRefresh) setRefreshing(true);
    try {
      const found = await fetchUserPage({ q: q || undefined, status: statusFilter, page: page + 1, limit: pageSize }, controller.signal);
      if (controller.signal.aborted) return;
      setData(found);
      // The last page can disappear, for example after its users changed status
      if (found.users.length === 0 && found.total > 0 && page > 0) setPage(Math.ceil(found.total / pageSize) - 1);
    } catch (err) {
      if (!controller.signal.aborted) toast.error(getErrorMessage(err, 'Failed to load users'));
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [q, statusFilter, page, pageSize]);

  useEffect(() => {
    void loadUsers();
    const timer = window.setInterval(() => void loadUsers(), ONLINE_REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      request.current?.abort();
    };
  }, [loadUsers]);

  useEffect(() => setPage(0), [q, statusFilter, pageSize]);

  const users = data?.users ?? [];
  const counts = data?.counts ?? { all: 0, active: 0, inactive: 0 };

  const applyStatus = async (user: AdminUser, isActive: boolean, notify = false) => {
    setPendingIds((prev) => new Set(prev).add(user.user_id));
    try {
      const updated = await setUserActive(user.user_id, isActive, notify);
      setData((prev) => prev && { ...prev, users: prev.users.map((u) => (u.user_id === updated.user_id ? updated : u)) });
      void loadUsers();
      const statusMsg = `${fullName(updated)} is now ${updated.is_active ? 'active' : 'inactive'}`;
      if (updated.notification_sent === false) {
        toast.error(`${statusMsg}, but the notification email could not be sent`);
      } else {
        toast.success(updated.notification_sent ? `${statusMsg} · notification sent` : statusMsg);
      }
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to update user status'));
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(user.user_id);
        return next;
      });
    }
  };

  const handleToggle = (user: AdminUser) => {
    // Deactivation locks the user out, so confirm it; activation asks whether to notify
    if (user.is_active) setConfirmUser(user);
    else setActivateUser(user);
  };

  const handleActivate = (notify: boolean) => {
    if (activateUser) void applyStatus(activateUser, true, notify);
    setActivateUser(null);
  };

  const handleConfirm = () => {
    if (confirmUser) void applyStatus(confirmUser, false);
    setConfirmUser(null);
  };

  return (
    <PageLayout
      title="Users"
      description="Manage access and see who is online."
      actions={<RefreshButton busy={refreshing} onClick={() => void loadUsers(true)} />}
    >
      <Toolbar>
        <SearchField
          label="Search users"
          placeholder="Name, email, company or ID"
          value={searchTerm}
          onChange={setSearchTerm}
        />
        <FilterToggle
          label="Account status"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'all', label: `All (${counts.all})` },
            { value: 'active', label: `Active (${counts.active})` },
            { value: 'inactive', label: `Inactive (${counts.inactive})` },
          ]}
        />
      </Toolbar>

      <TableContainer sx={cardSx}>
        <Table sx={{ minWidth: 1080 }}>
          <TableHead>
            <TableRow>
              <TableCell>Name</TableCell>
              <TableCell>Email</TableCell>
              <TableCell>Company</TableCell>
              <TableCell>Created</TableCell>
              <TableCell>Last active</TableCell>
              <TableCell>Account access</TableCell>
              <TableCell>Details</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableMessage columns={7} loading />
            ) : users.length === 0 ? (
              <TableMessage columns={7}>No users match these filters</TableMessage>
            ) : (
              users.map((user) => {
                const pending = pendingIds.has(user.user_id);
                const lastLogin = formatDateTime(user.last_login_at);
                return (
                  <TableRow key={user.user_id} hover>
                    <TableCell>
                      <Typography sx={{ fontWeight: 600, fontSize: '0.9rem', color: user.is_active ? tokens.ink : tokens.inkMuted }}>
                        {fullName(user)}
                      </Typography>
                      <Typography sx={secondarySx}>
                        {user.user_id} · @{user.username}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Box sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>{user.email}</Box>
                      <ToneChip
                        tone={user.email_verified ? 'ok' : 'warn'}
                        label={user.email_verified ? 'Verified' : 'Not verified'}
                      />
                    </TableCell>
                    <TableCell>{user.company_name || '—'}</TableCell>
                    <TableCell sx={nowrapSx}>{formatDate(user.created_at)}</TableCell>
                    <TableCell sx={nowrapSx}>
                      {user.is_online && (
                        <Tooltip title="Active in the last 5 minutes">
                          <ToneChip tone="ok" label="Online" />
                        </Tooltip>
                      )}
                      <Box>{formatDateTime(user.last_seen_at ?? user.last_login_at) ?? 'Never'}</Box>
                      {lastLogin && <Typography sx={secondarySx}>Last login {lastLogin}</Typography>}
                    </TableCell>
                    <TableCell sx={nowrapSx}>
                      <Tooltip title={user.is_active ? 'Deactivate user' : 'Activate user'}>
                        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
                          <Switch
                            checked={user.is_active}
                            disabled={pending || !can('users.write')}
                            onChange={() => handleToggle(user)}
                            inputProps={{ 'aria-label': `Toggle active status for ${user.username}` }}
                          />
                          <Box component="span" sx={{ width: 56, fontSize: '0.8rem', fontWeight: 600, color: user.is_active ? tokens.ink : tokens.inkMuted }}>
                            {pending ? <CircularProgress size={14} /> : user.is_active ? 'Active' : 'Inactive'}
                          </Box>
                        </Box>
                      </Tooltip>
                    </TableCell>
                    <TableCell sx={nowrapSx}>
                      <Button
                        component={Link}
                        to={`/users/${encodeURIComponent(user.user_id)}`}
                        size="small"
                        variant="outlined"
                      >
                        Open user
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        <TablePagination
          component="div"
          count={data?.total ?? 0}
          page={data && page * pageSize < data.total ? page : 0}
          onPageChange={(_, next) => setPage(next)}
          rowsPerPage={pageSize}
          onRowsPerPageChange={(e) => setPageSize(Number(e.target.value))}
          rowsPerPageOptions={[25, 50, 100]}
          labelRowsPerPage="Users per page"
        />
      </TableContainer>

      <Dialog
        open={Boolean(confirmUser)}
        onClose={() => setConfirmUser(null)}
      >
        <DialogTitle>Deactivate user?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            <strong>{confirmUser && fullName(confirmUser)}</strong> ({confirmUser?.email}) will
            no longer be able to sign in to NashZero. You can reactivate them at any time.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => setConfirmUser(null)}
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            variant="contained"
            color="error"
          >
            Deactivate
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={Boolean(activateUser)}
        onClose={() => setActivateUser(null)}
      >
        <DialogTitle>Activate user?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            <strong>{activateUser && fullName(activateUser)}</strong> will be able to sign in to
            NashZero. Do you want to notify them by email at <strong>{activateUser?.email}</strong>?
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => setActivateUser(null)}
          >
            Cancel
          </Button>
          <Button
            onClick={() => handleActivate(false)}
            variant="outlined"
          >
            No, just activate
          </Button>
          <Button
            onClick={() => handleActivate(true)}
            variant="contained"
          >
            Yes, notify user
          </Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
};

export default UsersPage;
