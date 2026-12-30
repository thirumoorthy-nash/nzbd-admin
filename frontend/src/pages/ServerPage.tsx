import { useCallback, useMemo, useState } from 'react';
import {
  Alert, Box, CircularProgress, LinearProgress, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, TableSortLabel, Tooltip, Typography,
} from '@mui/material';
import PageLayout from '../components/ui/PageLayout';
import { FilterToggle, RefreshButton, Toolbar } from '../components/ui/controls';
import { GIB, ServerCharts } from '../components/server/ServerCharts';
import { useServerPoll } from '../components/server/useServerPoll';
import { fetchServerHistory, fetchServerSnapshot, fetchUsers, type AdminUser } from '../lib/api';
import { SERVER_RANGES, type ServerRange, type ServerProcess } from '../lib/serverTypes';
import { fullName } from '../lib/users';
import { cardSx, tokens } from '../theme';

const LIVE_MS = 5_000;
const STALE_MS = 15_000;
const HISTORY_MS = 30_000;
const USERS_MS = 60_000;
// The live point is newer than the last history point by up to one history refresh; more is an outage
const LIVE_GAP_MS = 2 * HISTORY_MS;
const loadUsers = () => fetchUsers();
const shortClock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });
const percent = (value: number | null | undefined) => value == null ? 'Unavailable' : `${value.toFixed(1)}%`;
const gib = (bytes: number) => `${(bytes / GIB).toFixed(1)} GiB`;

const duration = (seconds: number) => {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
};

const unavailableLabels = {
  disk: 'disk usage', services: 'some PM2 service statuses',
  cpu: 'CPU utilization', ram: 'RAM', load: 'load average', processes: 'process data',
  core_attribution: 'core attribution for some processes', users_online: 'online-user count', run_owners: 'run ownership',
};

function ProcessTable({ processes, usersById }: { processes: ServerProcess[]; usersById: Map<string, AdminUser> }) {
  const [sort, setSort] = useState<'cpu_percent' | 'rss_bytes'>('cpu_percent');
  const sorted = useMemo(
    () => [...processes].sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1) || a.pid - b.pid),
    [processes, sort]
  );
  return (
    <TableContainer sx={{ ...cardSx, maxWidth: '100%', overflowX: 'auto' }} tabIndex={0} aria-label="Processes, scroll for more columns">
      <Table size="small" sx={{ minWidth: 720 }} aria-label="Top processes by CPU">
        <TableHead>
          <TableRow>
            <TableCell>Process</TableCell>
            <TableCell align="right">PID</TableCell>
            <TableCell align="right" sortDirection={sort === 'cpu_percent' ? 'desc' : false}>
              <Tooltip title="100% is one full logical core. A process can use several cores. Includes child processes that finished since the last sample.">
                <TableSortLabel active={sort === 'cpu_percent'} direction="desc" onClick={() => setSort('cpu_percent')}>
                  CPU %
                </TableSortLabel>
              </Tooltip>
            </TableCell>
            <TableCell align="right" sortDirection={sort === 'rss_bytes' ? 'desc' : false}>
              <TableSortLabel active={sort === 'rss_bytes'} direction="desc" onClick={() => setSort('rss_bytes')}>
                RAM (RSS)
              </TableSortLabel>
            </TableCell>
            <TableCell align="right">Main core</TableCell>
            <TableCell align="right">Running time</TableCell>
            <TableCell>User / run</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {sorted.map((process) => {
            // Without the user list the row still shows the ID
            const user = process.owner ? usersById.get(process.owner.user_id) : undefined;
            return (
              <TableRow key={process.pid}>
                <TableCell component="th" scope="row" sx={{ fontWeight: 600 }}>{process.name}</TableCell>
                <TableCell align="right">{process.pid}</TableCell>
                <TableCell align="right">{process.cpu_percent === null ? '—' : percent(process.cpu_percent)}</TableCell>
                <TableCell align="right">{process.rss_bytes >= GIB ? gib(process.rss_bytes) : `${(process.rss_bytes / 1024 ** 2).toFixed(0)} MiB`}</TableCell>
                <TableCell align="right">{process.main_core ?? '—'}</TableCell>
                <TableCell align="right">{duration(process.runtime_seconds)}</TableCell>
                <TableCell sx={{ maxWidth: 230, overflowWrap: 'anywhere' }}>
                  {user ? fullName(user) : process.owner?.user_id}
                  {user && <Typography variant="caption" display="block">{user.email}</Typography>}
                  {process.owner?.run_id && <Typography variant="caption" display="block">{process.owner.run_id}</Typography>}
                </TableCell>
              </TableRow>
            );
          })}
          {!sorted.length && <TableRow><TableCell colSpan={7}>Process data is unavailable.</TableCell></TableRow>}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

export default function ServerPage() {
  const [range, setRange] = useState<ServerRange>('15m');
  const historyRequest = useCallback((signal: AbortSignal) => fetchServerHistory(range, signal), [range]);
  const live = useServerPoll('live', fetchServerSnapshot, LIVE_MS);
  const history = useServerPoll(range, historyRequest, HISTORY_MS);
  const people = useServerPoll('users', loadUsers, USERS_MS).result?.data;
  const usersById = useMemo(() => new Map((people ?? []).map((user) => [user.user_id, user])), [people]);
  const sample = live.result?.data;
  const historyPoints = history.result?.data?.points;
  const points = useMemo(() => {
    const past = historyPoints ?? [];
    const last = past[past.length - 1]?.sampled_at;
    if (!sample || (last ?? 0) >= sample.sampled_at) return past;
    const gap = last !== undefined && sample.sampled_at - last > LIVE_GAP_MS
      ? [{ sampled_at: (last + sample.sampled_at) / 2, cpu_percent: null, ram_used_bytes: null, users_online: null }]
      : [];
    return [...past, ...gap, sample];
  }, [sample, historyPoints]);

  const checkedAt = live.result?.checkedAt ?? history.result?.checkedAt ?? Date.now();
  const end = Math.max(checkedAt, sample?.sampled_at ?? 0);
  const start = end - SERVER_RANGES.find((item) => item.value === range)!.minutes * 60_000;
  const stale = sample && checkedAt - sample.sampled_at > STALE_MS;
  const refresh = () => { live.refresh(); history.refresh(); };

  const tiles = sample ? [
    { label: 'CPU', value: percent(sample.cpu_percent) },
    { label: 'RAM used / total', value: sample.ram_used_bytes === null || sample.ram_total_bytes === null
        ? 'Unavailable' : `${gib(sample.ram_used_bytes)} / ${gib(sample.ram_total_bytes)}` },
    { label: 'Main disk used / total', value: sample.disk
        ? `${gib(sample.disk.used_bytes)} / ${gib(sample.disk.total_bytes)} (${percent(sample.disk.percent)})`
        : 'Unavailable' },
    { label: 'Users online', value: sample.users_online ?? 'Unavailable' },
    { label: '1-minute load / logical cores', value: sample.load_average === null || !sample.cores.length
        ? 'Unavailable' : `${sample.load_average[0].toFixed(2)} / ${sample.cores.length}` },
  ] : [];

  return (
    <PageLayout title="Server" description="Host utilization and active workloads. Live data refreshes every 5 seconds."
      actions={<RefreshButton busy={live.busy || history.busy} onClick={refresh} />}>
      {live.result?.error && <Alert severity="error">{live.result.error}</Alert>}
      {!sample && !live.result && (
        <Box role="status" sx={{ display: 'flex', gap: 1.5, alignItems: 'center' }}>
          <CircularProgress size={20} /> Loading server data…
        </Box>
      )}
      {!sample && live.result && !live.result.error && <Alert severity="info">Waiting for the first server sample.</Alert>}
      {sample && (
        <>
          <Typography variant="body2" color="text.secondary">Last sampled {shortClock.format(sample.sampled_at)}</Typography>
          {stale && <Alert severity="warning">The latest sample is stale. Showing the last recorded values.</Alert>}
          {!!sample.unavailable.length && (
            <Alert severity="warning">Unavailable in this sample: {sample.unavailable.map((key) => unavailableLabels[key]).join(', ')}.</Alert>
          )}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))', xl: 'repeat(5, minmax(0, 1fr))' }, gap: 1.5 }}>
            {tiles.map(({ label, value }) => (
              <Box key={label} sx={{ ...cardSx, p: { xs: 1.5, sm: 2 }, minWidth: 0 }}>
                <Typography variant="body2" color="text.secondary">{label}</Typography>
                <Typography sx={{ fontSize: { xs: '1rem', sm: '1.25rem' }, fontWeight: 700, overflowWrap: 'anywhere' }}>{value}</Typography>
              </Box>
            ))}
          </Box>
        </>
      )}
      <Box component="section" aria-labelledby="server-history-heading" sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
        <Typography component="h2" id="server-history-heading" variant="h6">Recent load</Typography>
        <Toolbar><FilterToggle label="History range" value={range} options={[...SERVER_RANGES]} onChange={setRange} /></Toolbar>
        {history.result?.error && <Alert severity="error">{history.result.error}</Alert>}
        {!history.result && <Typography role="status">Loading history…</Typography>}
        {history.result?.data && <Typography variant="body2" color="text.secondary">History averages samples within {history.result.data.bucket_seconds}-second intervals.</Typography>}
        <ServerCharts points={points} start={start} end={end} />
      </Box>
      {sample && (
        <>
          <Box component="section" aria-labelledby="server-service-heading">
            <Typography component="h2" id="server-service-heading" variant="h6" sx={{ mb: 1.5 }}>Main app services</Typography>
            {sample.services?.length ? (
              <Box component="ul" sx={{ ...cardSx, listStyle: 'none', px: 2, py: 0, m: 0 }}>
                {sample.services.map(({ name, status, uptime_seconds }) => (
                  <Box component="li" key={name} sx={{
                    display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
                    gap: 1, py: 1.25, '& + &': { borderTop: `1px solid ${tokens.line}` },
                  }}>
                    <Typography variant="body2" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
                    <Typography variant="body2" color={status === 'stopped' ? 'error' : 'text.secondary'}>
                      {status === 'running' ? `Running · ${duration(uptime_seconds ?? 0)}`
                        : status === 'stopped' ? 'Stopped' : 'Unknown'}
                    </Typography>
                  </Box>
                ))}
              </Box>
            ) : <Typography variant="body2" color="text.secondary">Service status unavailable.</Typography>}
          </Box>
          <Box component="section" aria-labelledby="server-cores-heading">
            <Typography component="h2" id="server-cores-heading" variant="h6">CPU by core</Typography>
            <Typography sx={{ mb: 1.5, color: tokens.inkMuted }} variant="body2">
              The busiest process on each core is estimated from thread CPU time and the last observed core.
            </Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 148px), 1fr))', gap: 1 }}>
              {sample.cores.map((core) => (
                <Box key={core.core} sx={{ ...cardSx, p: 1.25, minWidth: 0 }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 0.5, flexWrap: 'wrap', mb: 0.75 }}>
                    <Typography fontWeight={700} variant="body2">Core {core.core}</Typography>
                    <Typography variant="body2">{core.cpu_percent === null ? '—' : percent(core.cpu_percent)}</Typography>
                  </Box>
                  {core.cpu_percent !== null && <LinearProgress variant="determinate" value={core.cpu_percent} aria-label={`Core ${core.core} utilization`} />}
                  <Typography variant="caption" display="block" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>
                    {core.process_name ? `Mostly ${core.process_name}` : 'No process attributed'}
                    {core.pid != null && <Typography component="span" variant="caption" display="block" color="text.secondary">PID {core.pid}</Typography>}
                  </Typography>
                </Box>
              ))}
            </Box>
          </Box>
          <Box component="section" aria-labelledby="server-processes-heading" sx={{ minWidth: 0 }}>
            <Typography component="h2" id="server-processes-heading" variant="h6">Top processes</Typography>
            <Typography sx={{ mb: 1.5, color: tokens.inkMuted }} variant="body2">Top 15 by CPU. RSS includes shared memory.</Typography>
            <ProcessTable processes={sample.processes} usersById={usersById} />
          </Box>
        </>
      )}
    </PageLayout>
  );
}
