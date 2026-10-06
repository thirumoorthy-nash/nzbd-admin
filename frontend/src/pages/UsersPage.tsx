import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  InputAdornment,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  Paper,
} from '@mui/material';
import { Refresh as RefreshIcon, Search as SearchIcon } from '@mui/icons-material';
import toast from 'react-hot-toast';
import { AdminUser, fetchUsers, getErrorMessage, setUserActive } from '../lib/api';

type StatusFilter = 'all' | 'active' | 'inactive';

// Table styling follows nzbd-frontend's ProjectTable / ProjectTableRow
const headCellSx = {
  fontWeight: 600,
  color: '#1a1a1a',
  fontSize: '0.95rem',
  py: 2,
  whiteSpace: 'nowrap',
};
const bodyCellSx = { py: 2, color: '#666', fontSize: '0.95rem' };
const nowrapCellSx = { ...bodyCellSx, whiteSpace: 'nowrap' };
const onlineDotSx = {
  width: 8,
  height: 8,
  borderRadius: '50%',
  bgcolor: '#22c55e',
  animation: 'onlinePulse 2s ease-out infinite',
  '@keyframes onlinePulse': {
    '0%': { boxShadow: '0 0 0 0 rgba(34, 197, 94, 0.6)' },
    '70%': { boxShadow: '0 0 0 6px rgba(34, 197, 94, 0)' },
    '100%': { boxShadow: '0 0 0 0 rgba(34, 197, 94, 0)' },
  },
};

// Re-fetch in the background so online indicators stay current
const ONLINE_REFRESH_MS = 60_000;

const fullName = (user: AdminUser) =>
  [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username;

const formatDate = (value?: string | null) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

const formatDateTime = (value?: string | null) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString(undefined, {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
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
      if (!term) return true;
      return [fullName(user), user.username, user.email, user.company_name, user.user_id]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(term));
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
    <Box
      sx={{
        pt: 'var(--header-height)',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <Typography
        variant="h4"
        sx={{
          fontWeight: 600,
          mb: 2,
          mt: 1,
          color: '#4d99cc',
          textAlign: 'center',
          fontSize: '1.50rem',
          flexShrink: 0,
        }}
      >
        User Management
      </Typography>

      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          border: '1px solid #e0e0e0',
        }}
      >
        {/* Fixed header */}
        <Box
          sx={{
            flexShrink: 0,
            bgcolor: 'white',
            p: { xs: 2, md: 4 },
            pb: 2,
            borderBottom: '1px solid #e0e0e0',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 2,
          }}
        >
          <TextField
            placeholder="Search by name, email, company or ID"
            variant="outlined"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            sx={{
              flexGrow: 1,
              minWidth: 240,
              '& .MuiOutlinedInput-root': {
                borderRadius: 10,
                bgcolor: 'white',
                '& fieldset': { borderColor: '#e0e0e0' },
                '&:hover fieldset': { borderColor: '#d0d0d0' },
                '&.Mui-focused fieldset': { borderColor: '#4d99cc', borderWidth: '1px' },
              },
              '& .MuiInputBase-input': { padding: '10px 12px' },
            }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon sx={{ color: '#999' }} />
                </InputAdornment>
              ),
            }}
          />
          <ToggleButtonGroup
            exclusive
            size="small"
            value={statusFilter}
            onChange={(_, value: StatusFilter | null) => value && setStatusFilter(value)}
            sx={{
              '& .MuiToggleButton-root': {
                textTransform: 'none',
                fontWeight: 600,
                px: 2,
                color: '#666',
                borderColor: '#e0e0e0',
                '&.Mui-selected': {
                  bgcolor: 'rgba(232, 246, 255, 0.95)',
                  color: '#4d99cc',
                  '&:hover': { bgcolor: 'rgba(232, 246, 255, 1)' },
                },
              },
              '& .MuiToggleButton-root:first-of-type': { borderRadius: '20px 0 0 20px' },
              '& .MuiToggleButton-root:last-of-type': { borderRadius: '0 20px 20px 0' },
            }}
          >
            <ToggleButton value="all">All ({counts.all})</ToggleButton>
            <ToggleButton value="active">Active ({counts.active})</ToggleButton>
            <ToggleButton value="inactive">Inactive ({counts.inactive})</ToggleButton>
          </ToggleButtonGroup>
          <Tooltip title="Refresh users">
            <span>
              <IconButton
                onClick={() => void loadUsers(true)}
                disabled={refreshing}
                aria-label="Refresh users"
                sx={{
                  width: 44,
                  height: 44,
                  border: '1px solid #dbeaf3',
                  bgcolor: 'rgba(245, 249, 253, 0.92)',
                  color: '#4d99cc',
                  boxShadow: '0 2px 8px rgba(77,153,204,0.08)',
                  '&:hover': { bgcolor: 'rgba(232, 246, 255, 0.95)', borderColor: '#b8d8ea' },
                  '&.Mui-disabled': { color: '#9bbfd6', bgcolor: 'rgba(245, 249, 253, 0.75)' },
                }}
              >
                {refreshing ? (
                  <CircularProgress size={18} sx={{ color: '#4d99cc' }} />
                ) : (
                  <RefreshIcon fontSize="small" />
                )}
              </IconButton>
            </span>
          </Tooltip>
        </Box>

        {/* Scrollable table */}
        <Box sx={{ flex: 1, minHeight: 0, p: { xs: 2, md: 4 }, pt: 2, overflowY: 'auto' }}>
          <Typography
            variant="h6"
            sx={{ fontWeight: 600, mb: 3, color: '#1a1a1a', fontSize: '1.25rem' }}
          >
            All Users
          </Typography>

          <TableContainer
            component={Paper}
            sx={{
              borderRadius: 3,
              boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
              border: '1px solid #e0e0e0',
            }}
          >
            <Table sx={{ minWidth: 980 }}>
              <TableHead>
                <TableRow>
                  <TableCell sx={headCellSx}>Name</TableCell>
                  <TableCell sx={headCellSx}>Email</TableCell>
                  <TableCell sx={headCellSx}>Company</TableCell>
                  <TableCell sx={headCellSx}>Created At</TableCell>
                  <TableCell sx={headCellSx}>Last Active</TableCell>
                  <TableCell sx={headCellSx}>Email Verified</TableCell>
                  <TableCell sx={headCellSx} align="center">
                    Active
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={7} align="center" sx={{ py: 4 }}>
                      <CircularProgress sx={{ color: '#4d99cc' }} />
                    </TableCell>
                  </TableRow>
                ) : filteredUsers.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} align="center" sx={{ py: 4, color: '#666' }}>
                      No users found
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredUsers.map((user) => {
                    const pending = pendingIds.has(user.user_id);
                    return (
                      <TableRow
                        key={user.user_id}
                        hover
                        sx={{
                          transition: 'background-color 180ms ease',
                          '&:hover': { bgcolor: '#f8f9fa' },
                          ...(!user.is_active && { bgcolor: 'rgba(0,0,0,0.02)' }),
                        }}
                      >
                        <TableCell sx={{ py: 2 }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                            <Typography
                              sx={{
                                fontWeight: 500,
                                fontSize: '0.95rem',
                                color: user.is_active ? '#1a1a1a' : '#999',
                              }}
                            >
                              {fullName(user)}
                            </Typography>
                          </Box>
                          <Typography sx={{ fontSize: '0.8rem', color: '#999' }}>
                            {user.user_id} · @{user.username}
                          </Typography>
                        </TableCell>
                        <TableCell sx={bodyCellSx}>{user.email}</TableCell>
                        <TableCell sx={bodyCellSx}>{user.company_name || '—'}</TableCell>
                        <TableCell sx={nowrapCellSx}>{formatDate(user.created_at)}</TableCell>
                        <TableCell sx={nowrapCellSx}>
                          {user.is_online && (
                            <Tooltip title="Active in the last 5 minutes">
                              <Box
                                sx={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 0.75,
                                  mb: 0.5,
                                  px: 1,
                                  py: 0.25,
                                  borderRadius: 999,
                                  bgcolor: 'rgba(74, 222, 128, 0.15)',
                                  color: '#15803d',
                                  fontSize: '0.75rem',
                                  fontWeight: 600,
                                }}
                              >
                                <Box sx={onlineDotSx} />
                                Online
                              </Box>
                            </Tooltip>
                          )}
                          <Box>
                            {formatDateTime(user.last_seen_at ?? user.last_login_at) ?? 'Never'}
                          </Box>
                          {formatDateTime(user.last_login_at) && (
                            <Typography sx={{ fontSize: '0.8rem', color: '#999' }}>
                              Last login {formatDateTime(user.last_login_at)}
                            </Typography>
                          )}
                        </TableCell>
                        <TableCell sx={nowrapCellSx}>
                          <Chip
                            label={user.email_verified ? 'Verified' : 'Pending'}
                            size="small"
                            sx={{
                              fontWeight: 600,
                              fontSize: '0.75rem',
                              ...(user.email_verified
                                ? { color: '#15803d', bgcolor: 'rgba(74, 222, 128, 0.15)' }
                                : { color: '#b45309', bgcolor: 'rgba(251, 191, 36, 0.18)' }),
                            }}
                          />
                        </TableCell>
                        <TableCell align="center" sx={{ py: 1 }}>
                          <Tooltip
                            title={user.is_active ? 'Deactivate user' : 'Activate user'}
                          >
                            <Box
                              component="span"
                              sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
                            >
                              <Switch
                                checked={user.is_active}
                                disabled={pending}
                                onChange={() => handleToggle(user)}
                                inputProps={{
                                  'aria-label': `Toggle active status for ${user.username}`,
                                }}
                                sx={{
                                  '& .MuiSwitch-switchBase.Mui-checked': { color: '#4d99cc' },
                                  '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': {
                                    bgcolor: '#4d99cc',
                                  },
                                }}
                              />
                              <Box
                                component="span"
                                sx={{
                                  width: 56,
                                  textAlign: 'left',
                                  fontSize: '0.8rem',
                                  fontWeight: 600,
                                  color: user.is_active ? '#4d99cc' : '#999',
                                }}
                              >
                                {pending ? (
                                  <CircularProgress size={14} sx={{ color: '#4d99cc' }} />
                                ) : user.is_active ? (
                                  'Active'
                                ) : (
                                  'Inactive'
                                )}
                              </Box>
                            </Box>
                          </Tooltip>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      </Box>

      <Dialog
        open={Boolean(confirmUser)}
        onClose={() => setConfirmUser(null)}
        PaperProps={{ sx: { borderRadius: 3, p: 1 } }}
      >
        <DialogTitle sx={{ color: '#1a1a1a', fontWeight: 600 }}>Deactivate user?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            <strong>{confirmUser && fullName(confirmUser)}</strong> ({confirmUser?.email}) will
            no longer be able to sign in to NashZero. You can reactivate them at any time.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => setConfirmUser(null)}
            sx={{ textTransform: 'none', color: '#666' }}
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            variant="contained"
            sx={{
              textTransform: 'none',
              fontWeight: 600,
              borderRadius: 10,
              px: 3,
              bgcolor: '#1a1a1a',
              boxShadow: 'none',
              '&:hover': { bgcolor: '#333', boxShadow: 'none' },
            }}
          >
            Deactivate
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={Boolean(activateUser)}
        onClose={() => setActivateUser(null)}
        PaperProps={{ sx: { borderRadius: 3, p: 1 } }}
      >
        <DialogTitle sx={{ color: '#1a1a1a', fontWeight: 600 }}>Activate user?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            <strong>{activateUser && fullName(activateUser)}</strong> will be able to sign in to
            NashZero. Do you want to notify them by email at <strong>{activateUser?.email}</strong>?
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => setActivateUser(null)}
            sx={{ textTransform: 'none', color: '#666' }}
          >
            Cancel
          </Button>
          <Button
            onClick={() => handleActivate(false)}
            variant="outlined"
            sx={{
              textTransform: 'none',
              fontWeight: 600,
              borderRadius: 10,
              px: 3,
              color: '#4d99cc',
              borderColor: '#4d99cc',
              '&:hover': { borderColor: '#3d89bc', bgcolor: 'rgba(232, 246, 255, 0.95)' },
            }}
          >
            No, just activate
          </Button>
          <Button
            onClick={() => handleActivate(true)}
            variant="contained"
            sx={{
              textTransform: 'none',
              fontWeight: 600,
              borderRadius: 10,
              px: 3,
              bgcolor: '#4d99cc',
              boxShadow: 'none',
              '&:hover': { bgcolor: '#3d89bc', boxShadow: 'none' },
            }}
          >
            Yes, notify user
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default UsersPage;
