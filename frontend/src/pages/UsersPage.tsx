import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { FilterToggle, RefreshButton, SearchField, TableMessage, ToneChip, Toolbar } from '../components/ui/controls';
import PageLayout from '../components/ui/PageLayout';
import { AdminUser, fetchUsers, getErrorMessage, setUserActive } from '../lib/api';
import { formatDateTime, fullName, matchesUser } from '../lib/users';
import { cardSx, tokens } from '../theme';

type StatusFilter = 'all' | 'active' | 'inactive';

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
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [confirmUser, setConfirmUser] = useState<AdminUser | null>(null);
  const [activateUser, setActivateUser] = useState<AdminUser | null>(null);

  const loadUsers = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      setUsers(await fetchUsers());
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to load users'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
    const timer = window.setInterval(() => void loadUsers(), ONLINE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [loadUsers]);

  const counts = useMemo(() => {
    const active = users.filter((u) => u.is_active).length;
    return { all: users.length, active, inactive: users.length - active };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return users.filter((user) => {
      if (statusFilter === 'active' && !user.is_active) return false;
      if (statusFilter === 'inactive' && user.is_active) return false;
      return !term || matchesUser(user, term);
    });
  }, [users, searchTerm, statusFilter]);

  const applyStatus = async (user: AdminUser, isActive: boolean, notify = false) => {
    setPendingIds((prev) => new Set(prev).add(user.user_id));
    try {
      const updated = await setUserActive(user.user_id, isActive, notify);
      setUsers((prev) => prev.map((u) => (u.user_id === updated.user_id ? updated : u)));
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
              <TableCell>Activity</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableMessage columns={7} loading />
            ) : filteredUsers.length === 0 ? (
              <TableMessage columns={7}>No users match these filters</TableMessage>
            ) : (
              filteredUsers.map((user) => {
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
                            disabled={pending}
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
                        to={`/activity?user=${encodeURIComponent(user.user_id)}&days=7`}
                        size="small"
                        variant="outlined"
                      >
                        View activity
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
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
