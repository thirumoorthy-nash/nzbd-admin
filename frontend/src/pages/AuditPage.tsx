import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, MenuItem, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField,
} from '@mui/material';
import PageLayout from '../components/ui/PageLayout';
import { TableMessage } from '../components/ui/controls';
import { fetchAdminAudit, getErrorMessage, type AdminAuditItem, type AuditFilters } from '../lib/api';
import { formatDateTime } from '../lib/users';
import { cardSx } from '../theme';

const ACTIONS = {
  sign_in: 'Sign in',
  'user.activate': 'Activate user',
  'user.deactivate': 'Deactivate user',
  'invoice.create': 'Create invoice',
  'invoice.send': 'Send invoice',
  'invoice.mark_paid': 'Mark invoice paid',
  'invoice.cancel': 'Cancel invoice',
  'run.stop': 'Stop run',
  'credits.adjust': 'Adjust credits',
  'support.update': 'Update support message',
  'support.note': 'Add support note',
  'announcement.publish': 'Publish notice',
  'announcement.clear': 'Remove notice',
  'team.role': 'Change admin role',
  'team.mfa_reset': 'Reset two-factor sign-in',
  'mfa.enable': 'Turn on two-factor sign-in',
  'mfa.disable': 'Turn off two-factor sign-in',
  'mfa.recovery_code': 'Use a recovery code',
};
const RESULTS = { pending: 'Outcome not recorded', succeeded: 'Succeeded', failed: 'Failed', partial: 'Partially completed' };
const EMPTY: AuditFilters = { action: '', result: '', admin_id: '', target: '' };

export default function AuditPage() {
  const [draft, setDraft] = useState(EMPTY);
  const [filters, setFilters] = useState(EMPTY);
  const [before, setBefore] = useState<string | null>(null);
  const [rows, setRows] = useState<AdminAuditItem[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError(null);
    void fetchAdminAudit(filters, before, controller.signal).then((page) => {
      if (controller.signal.aborted) return;
      setRows((previous) => before ? [...previous, ...page.items] : page.items);
      setNextBefore(page.next_before);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(getErrorMessage(reason, 'Could not load admin actions'));
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [filters, before, revision]);

  const apply = (value: AuditFilters) => {
    setRows([]);
    setNextBefore(null);
    setBefore(null);
    setFilters({ ...value, admin_id: value.admin_id.trim(), target: value.target.trim() });
  };

  return (
    <PageLayout title="Audit log" description="Sign-ins and every change an admin made.">
      <Box component="form" sx={{ ...cardSx, p: 2, display: 'flex', gap: 1.5, flexWrap: 'wrap' }}
        onSubmit={(event) => { event.preventDefault(); apply(draft); }}>
        <TextField select label="Action" value={draft.action} sx={{ flex: '1 1 150px' }}
          onChange={(event) => setDraft({ ...draft, action: event.target.value })}>
          <MenuItem value="">All actions</MenuItem>
          {Object.entries(ACTIONS).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
        </TextField>
        <TextField select label="Result" value={draft.result} sx={{ flex: '1 1 150px' }}
          onChange={(event) => setDraft({ ...draft, result: event.target.value })}>
          <MenuItem value="">All results</MenuItem>
          {Object.entries(RESULTS).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
        </TextField>
        <TextField label="Admin ID" value={draft.admin_id} sx={{ flex: '1 1 150px' }} slotProps={{ htmlInput: { maxLength: 64 } }}
          onChange={(event) => setDraft({ ...draft, admin_id: event.target.value })} />
        <TextField label="Target ID" value={draft.target} sx={{ flex: '1 1 150px' }} slotProps={{ htmlInput: { maxLength: 128 } }}
          onChange={(event) => setDraft({ ...draft, target: event.target.value })} />
        <Button type="submit" variant="contained">Apply filters</Button>
        <Button onClick={() => { setDraft(EMPTY); apply(EMPTY); }}>Clear</Button>
      </Box>
      {error && <Alert severity="error" action={<Button onClick={() => setRevision((value) => value + 1)}>Retry</Button>}>{error}</Alert>}
      <TableContainer sx={{ ...cardSx, maxWidth: '100%', overflowX: 'auto' }} tabIndex={0} aria-label="Audit log, scroll for more columns">
        <Table size="small" sx={{ minWidth: 690 }} aria-label="Admin actions">
          <TableHead><TableRow>{['Time', 'Admin', 'Action', 'Target', 'Result', 'IP'].map((label) => (
            <TableCell key={label}>{label}</TableCell>
          ))}</TableRow></TableHead>
          <TableBody>
            {rows.map((item) => (
              <TableRow key={item.id}>
                <TableCell>{formatDateTime(item.at)}</TableCell>
                <TableCell>{item.admin_name || item.admin_id || 'Unidentified'}</TableCell>
                <TableCell>{ACTIONS[item.action as keyof typeof ACTIONS] ?? item.action}</TableCell>
                <TableCell>{item.target ?? '—'}</TableCell>
                <TableCell>{RESULTS[item.result]}</TableCell>
                <TableCell>{item.ip ?? '—'}</TableCell>
              </TableRow>
            ))}
            {!rows.length && <TableMessage columns={6}>{busy ? 'Loading admin actions…' : 'No actions to display'}</TableMessage>}
          </TableBody>
        </Table>
      </TableContainer>
      {nextBefore && <Button disabled={busy} onClick={() => setBefore(nextBefore)}>Load older actions</Button>}
    </PageLayout>
  );
}
