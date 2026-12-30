import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography,
} from '@mui/material';
import { Link, useParams } from 'react-router-dom';
import ActivityRow, { ACTIVITY_COLUMNS } from '../components/activity/ActivityRow';
import StopRunDialog from '../components/activity/StopRunDialog';
import { formatCredits, formatMoney, invoiceNumber, STATUS_STYLE } from '../components/invoices/invoiceUi';
import SupportList from '../components/support/SupportList';
import CreditsCard from '../components/users/CreditsCard';
import { RefreshButton, TableMessage, ToneChip } from '../components/ui/controls';
import PageLayout from '../components/ui/PageLayout';
import {
  type ActivityItem, type ActivityList, type AdminUser, fetchActivity, fetchInvoices, fetchUser, getErrorMessage,
  type Invoice, type UserSession,
} from '../lib/api';
import { useAdmin } from '../lib/useAdmin';
import { formatDateTime, fullName } from '../lib/users';
import { cardSx, tokens } from '../theme';

const ACTIVITY_DAYS = 7;
const ACTIVITY_ROWS = 15;

const Section: React.FC<{ title: string; action?: React.ReactNode; children: React.ReactNode }> = ({ title, action, children }) => (
  <Box component="section" sx={{ ...cardSx, p: 2 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1.5 }}>
      <Typography component="h2" sx={{ fontWeight: 700, color: tokens.ink, mr: 'auto' }}>{title}</Typography>
      {action}
    </Box>
    {children}
  </Box>
);

/** Loads one section; each fails on its own, so one outage does not hide the rest of the page. */
function useSection<T>(load: () => Promise<T>, fallback: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    setError(null);
    load().then(setData).catch((err) => setError(getErrorMessage(err, fallback)));
  }, [load, fallback]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}

const Failed: React.FC<{ message: string; onRetry: () => void }> = ({ message, onRetry }) => (
  <Alert severity="error" action={<Button size="small" color="inherit" onClick={onRetry}>Try again</Button>}>{message}</Alert>
);

const Activity: React.FC<{ user: AdminUser }> = ({ user }) => {
  const load = useCallback(
    (): Promise<ActivityList> => fetchActivity({ userId: user.user_id, view: 'all', phase: 'all', days: ACTIVITY_DAYS }), [user.user_id]
  );
  const { data, error, reload } = useSection(load, 'Activity could not be loaded');
  const [stopping, setStopping] = useState<ActivityItem | null>(null);
  if (error) return <Failed message={error} onRetry={reload} />;
  const failed = data?.items.filter((item) => item.status === 'failed').length ?? 0;
  return (
    <>
      {data && (
        <Typography sx={{ fontSize: '0.85rem', color: tokens.inkMuted, mb: 1 }}>
          {data.items.length}{data.truncated ? '+' : ''} runs and errors in {ACTIVITY_DAYS} days · {failed} failed
          {data.items.length > ACTIVITY_ROWS ? ` · newest ${ACTIVITY_ROWS} shown` : ''}
        </Typography>
      )}
      {Boolean(data?.unavailable.length) && <Alert severity="warning">Could not read: {data?.unavailable.join(', ')}</Alert>}
      <TableContainer>
        <Table sx={{ minWidth: 1080 }} aria-label="Recent activity">
          <TableHead><TableRow>
            {['User', 'Triggered', 'Phase', 'Status', 'Started', 'Duration'].map((label) => <TableCell key={label}>{label}</TableCell>)}
            <TableCell align="right">Details</TableCell>
          </TableRow></TableHead>
          <TableBody>
            {!data ? <TableMessage columns={ACTIVITY_COLUMNS} loading /> : data.items.length === 0 ? (
              <TableMessage columns={ACTIVITY_COLUMNS}>No activity in the last {ACTIVITY_DAYS} days</TableMessage>
            ) : data.items.slice(0, ACTIVITY_ROWS).map((item) => (
              <ActivityRow key={item.id} item={item} user={user} now={Date.now()} onStop={setStopping} />
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {stopping && <StopRunDialog item={stopping} user={user} onClose={() => setStopping(null)} onDone={reload} />}
    </>
  );
};

const Invoices: React.FC<{ userId: string }> = ({ userId }) => {
  const load = useCallback(async (): Promise<Invoice[]> => (await fetchInvoices(userId)).items, [userId]);
  const { data, error, reload } = useSection(load, 'Invoices could not be loaded');
  if (error) return <Failed message={error} onRetry={reload} />;
  return (
    <TableContainer>
      <Table size="small" sx={{ minWidth: 640 }} aria-label="Invoices">
        <TableHead><TableRow>
          <TableCell>Invoice</TableCell><TableCell>Item</TableCell><TableCell align="right">Amount</TableCell>
          <TableCell>Created</TableCell><TableCell>Status</TableCell>
        </TableRow></TableHead>
        <TableBody>
          {!data ? <TableMessage columns={5} loading /> : data.length === 0 ? <TableMessage columns={5}>No invoices</TableMessage> : data.map((inv) => {
            const style = STATUS_STYLE[inv.display_status] ?? STATUS_STYLE.failed;
            return (
              <TableRow key={inv.order_id}>
                <TableCell>{invoiceNumber(inv)}</TableCell>
                <TableCell>{inv.label} · {formatCredits(inv.credits)}</TableCell>
                <TableCell align="right">{formatMoney(inv.currency, inv.total)}</TableCell>
                <TableCell>{formatDateTime(inv.created_at) ?? '—'}</TableCell>
                <TableCell><ToneChip tone={style.tone} label={style.label} /></TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
};

const Sessions: React.FC<{ sessions: UserSession[] }> = ({ sessions }) => (
  <TableContainer>
    <Table size="small" sx={{ minWidth: 640 }} aria-label="Recent sign-ins">
      <TableHead><TableRow>
        {['Signed in', 'Last seen', 'State', 'IP', 'Browser'].map((label) => <TableCell key={label}>{label}</TableCell>)}
      </TableRow></TableHead>
      <TableBody>
        {sessions.length === 0 ? <TableMessage columns={5}>This user has never signed in</TableMessage> : sessions.map((s, i) => (
          <TableRow key={`${s.created_at}${i}`}>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDateTime(s.created_at) ?? '—'}</TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDateTime(s.last_seen_at) ?? '—'}</TableCell>
            <TableCell>{s.status === 'active' ? 'Signed in' : `Ended${s.ended_reason ? ` (${s.ended_reason.replace(/_/g, ' ')})` : ''}`}</TableCell>
            <TableCell>{s.ip_address ?? '—'}</TableCell>
            <TableCell sx={{ maxWidth: 380, overflowWrap: 'anywhere' }}>{s.user_agent ?? '—'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </TableContainer>
);

const UserPage: React.FC = () => {
  const { userId = '' } = useParams();
  const { can } = useAdmin();
  const [revision, setRevision] = useState(0);
  const load = useCallback(() => fetchUser(userId), [userId]);
  const { data, error, reload } = useSection(load, 'The user could not be loaded');
  const user = data?.user;

  const facts: [string, React.ReactNode][] = user ? [
    ['User ID', user.user_id],
    ['Username', user.username],
    ['Email', `${user.email} (${user.email_verified ? 'verified' : 'not verified'})`],
    ['Company', user.company_name || '—'],
    ['Phone', user.phone_number || '—'],
    ['Created', formatDateTime(user.created_at) ?? '—'],
    ['Last active', formatDateTime(user.last_seen_at ?? user.last_login_at) ?? 'Never'],
  ] : [];

  return (
    <PageLayout
      title={user ? fullName(user) : 'User'}
      description="Account, runs, credits, invoices and support messages in one place."
      actions={(
        <>
          <Button component={Link} to="/users">All users</Button>
          <RefreshButton busy={!data && !error} onClick={() => { reload(); setRevision((value) => value + 1); }} />
        </>
      )}
    >
      {error && <Failed message={error} onRetry={reload} />}
      {!user && !error && <CircularProgress aria-label="Loading user" sx={{ alignSelf: 'center' }} />}
      {user && data && (
        <React.Fragment key={`${user.user_id}:${revision}`}>
          <Section
            title="Account"
            action={(
              <>
                <ToneChip tone={user.is_online ? 'ok' : 'neutral'} label={user.is_online ? 'Online' : 'Offline'} />
                <ToneChip tone={user.is_active ? 'ok' : 'danger'} label={user.is_active ? 'Active' : 'Inactive'} />
              </>
            )}
          >
            <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 1.5 }}>
              {facts.map(([label, value]) => (
                <Box key={label}>
                  <Box component="dt" sx={{ fontSize: '0.8rem', color: tokens.inkMuted }}>{label}</Box>
                  <Box component="dd" sx={{ m: 0, color: tokens.ink, overflowWrap: 'anywhere' }}>{value}</Box>
                </Box>
              ))}
            </Box>
          </Section>
          {can('support.read') && <Section title="Support messages"><SupportList filters={{ user_id: user.user_id }} showUser={false} /></Section>}
          {can('activity.read') && (
            <Section
              title="Runs and errors"
              action={<Button component={Link} size="small" to={`/activity?user=${encodeURIComponent(user.user_id)}&days=30`}>See all activity</Button>}
            >
              <Activity user={user} />
            </Section>
          )}
          {can('credits.read') && <Section title="Credits"><CreditsCard userId={user.user_id} name={fullName(user)} /></Section>}
          {can('invoices.read') && <Section title="Invoices"><Invoices userId={user.user_id} /></Section>}
          <Section title="Recent sign-ins"><Sessions sessions={data.sessions} /></Section>
        </React.Fragment>
      )}
    </PageLayout>
  );
};

export default UserPage;
