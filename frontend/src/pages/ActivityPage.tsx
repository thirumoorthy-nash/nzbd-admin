import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { useSearchParams } from 'react-router-dom';
import ActivityRow, { ACTIVITY_COLUMNS } from '../components/activity/ActivityRow';
import StopRunDialog from '../components/activity/StopRunDialog';
import { isActive } from '../components/activity/activityUi';
import { FilterToggle, RefreshButton, TableMessage, ToneChip, Toolbar } from '../components/ui/controls';
import PageLayout from '../components/ui/PageLayout';
import { ActivityFilters, ActivityItem, ActivityList, AdminUser, fetchActivity, fetchUsers, getErrorMessage } from '../lib/api';
import { formatDateTime, fullName, matchesUser } from '../lib/users';
import { cardSx, tokens } from '../theme';

const REFRESH_MS = 15_000;
const VIEWS: { value: ActivityFilters['view']; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'In progress' },
  { value: 'failed', label: 'Errors' },
];
const PHASES: { value: ActivityFilters['phase']; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'context', label: 'Context' },
  { value: 'massing', label: 'Massing' },
  { value: 'passive', label: 'Passive' },
  { value: 'active', label: 'Active' },
];
const PERIODS = [
  { value: 1, label: 'Last 24 hours' },
  { value: 7, label: 'Last 7 days' },
  { value: 30, label: 'Last 30 days' },
];

const pick = <T,>(options: { value: T }[], raw: string | null) =>
  (options.find((o) => String(o.value) === raw) ?? options[0]).value;

const ActivityPage: React.FC = () => {
  // Filters live in the URL, so a view can be bookmarked or shared with another admin
  const [params, setParams] = useSearchParams();
  const userId = params.get('user');
  const view = pick(VIEWS, params.get('view'));
  const phase = pick(PHASES, params.get('phase'));
  const days = pick(PERIODS, params.get('days'));

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [data, setData] = useState<ActivityList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [stopping, setStopping] = useState<ActivityItem | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setRefreshing(true);
    try {
      const [activity, people] = await Promise.all([
        fetchActivity({ userId, view, phase, days }),
        // Names are a convenience: without them rows show the user ID
        fetchUsers().catch(() => null),
      ]);
      if (request !== latest.current) return;
      setData(activity);
      if (people) setUsers(people);
      setError(null);
    } catch (err) {
      if (request === latest.current) setError(getErrorMessage(err, 'Failed to load user activity'));
    } finally {
      if (request === latest.current) {
        setNow(Date.now());
        setRefreshing(false);
      }
    }
  }, [userId, view, phase, days]);

  useEffect(() => {
    setData(null);
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      latest.current += 1;
    };
  }, [load]);

  const setFilter = (name: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true }
    );

  const usersById = useMemo(() => new Map(users.map((u) => [u.user_id, u])), [users]);
  const selected = userId ? usersById.get(userId) : undefined;
  const items = data?.items ?? [];
  const running = items.filter(isActive);
  const failed = items.filter((i) => i.status === 'failed').length;

  return (
    <PageLayout
      title="User activity"
      description="What each user is running, which phase it is in, and any errors. Updates every 15 seconds."
      actions={<RefreshButton busy={refreshing} onClick={() => void load()} />}
    >
      <Toolbar>
        <Autocomplete
          options={users}
          value={selected ?? null}
          onChange={(_, user) => setFilter('user', user?.user_id ?? null)}
          getOptionLabel={(u) => `${fullName(u)} · ${u.email}`}
          getOptionKey={(u) => u.user_id}
          isOptionEqualToValue={(a, b) => a.user_id === b.user_id}
          filterOptions={(options, state) => {
            const term = state.inputValue.trim().toLowerCase();
            return (term ? options.filter((u) => matchesUser(u, term)) : options).slice(0, 50);
          }}
          renderInput={(props) => <TextField {...props} label="User" placeholder="All users" />}
          sx={{ flex: '1 1 260px' }}
        />
        <FilterToggle label="Status" value={view} options={VIEWS} onChange={(v) => setFilter('view', v)} />
        <FilterToggle label="Phase" value={phase} options={PHASES} onChange={(v) => setFilter('phase', v)} />
        <TextField select label="Period" value={days} onChange={(e) => setFilter('days', e.target.value)} sx={{ minWidth: 150 }}>
          {PERIODS.map((p) => (
            <MenuItem key={p.value} value={p.value}>
              {p.label}
            </MenuItem>
          ))}
        </TextField>
      </Toolbar>

      {userId && (
        <Box sx={{ ...cardSx, p: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2 }}>
          <Box sx={{ flex: '1 1 240px' }}>
            <Typography component="h2" sx={{ fontWeight: 700, color: tokens.ink }}>
              {selected ? fullName(selected) : userId}
            </Typography>
            <Typography sx={{ fontSize: '0.85rem', color: tokens.inkMuted }}>
              {selected
                ? `Last active ${formatDateTime(selected.last_seen_at ?? selected.last_login_at) ?? 'never'}`
                : 'This user is not in the user list'}
            </Typography>
          </Box>
          {selected && <ToneChip tone={selected.is_online ? 'ok' : 'neutral'} label={selected.is_online ? 'Online' : 'Offline'} />}
          <Button variant="outlined" onClick={() => setFilter('user', null)}>
            Show all users
          </Button>
        </Box>
      )}

      {error && (
        <Alert
          severity="error"
          action={
            <Button size="small" color="inherit" onClick={() => void load()}>
              Try again
            </Button>
          }
        >
          {error}
          {data ? '. Showing the last loaded activity.' : ''}
        </Alert>
      )}
      {Boolean(data?.unavailable.length) && (
        <Alert severity="warning">Could not read: {data?.unavailable.join(', ')}. This list is incomplete.</Alert>
      )}

      <Box sx={{ ...cardSx, overflow: 'hidden' }}>
        <Box sx={{ p: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }} aria-live="polite">
          <Typography component="h2" sx={{ fontWeight: 700, color: tokens.ink, mr: 'auto' }}>
            Activity
          </Typography>
          {data && (
            <Typography sx={{ fontSize: '0.85rem', color: tokens.inkMuted }}>
              {data.truncated ? `Newest ${items.length} shown` : `${items.length} shown`} · {running.length} in progress · {failed} failed
              {data.truncated ? '. Narrow the filters to see older activity.' : ''}
            </Typography>
          )}
        </Box>
        <TableContainer>
          <Table sx={{ minWidth: 1080 }}>
            <TableHead>
              <TableRow>
                <TableCell>User</TableCell>
                <TableCell>Triggered</TableCell>
                <TableCell>Phase</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Started</TableCell>
                <TableCell>Duration</TableCell>
                <TableCell align="right">Details</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {!data ? (
                <TableMessage columns={ACTIVITY_COLUMNS} loading={!error}>
                  Activity could not be loaded
                </TableMessage>
              ) : items.length === 0 ? (
                <TableMessage columns={ACTIVITY_COLUMNS}>No activity matches these filters</TableMessage>
              ) : (
                items.map((item) => <ActivityRow key={item.id} item={item} user={usersById.get(item.user_id)} now={now} onStop={setStopping} />)
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>

      {stopping && (
        <StopRunDialog
          item={stopping}
          user={usersById.get(stopping.user_id)}
          onClose={() => setStopping(null)}
          onDone={() => void load()}
        />
      )}
    </PageLayout>
  );
};

export default ActivityPage;
