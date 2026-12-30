import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, MenuItem, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import toast from 'react-hot-toast';
import { TableMessage, ToneChip } from '../components/ui/controls';
import PageLayout from '../components/ui/PageLayout';
import { type AdminRole, changeRole, fetchTeam, getErrorMessage, resetMfa, type TeamMember } from '../lib/api';
import { useAdmin } from '../lib/useAdmin';
import { cardSx, tokens } from '../theme';

const ROLES: { value: AdminRole; label: string; can: string }[] = [
  { value: 'owner', label: 'Owner', can: 'Everything, including admin roles and the audit log' },
  { value: 'support', label: 'Support', can: 'Users, support messages, stopping runs, seeing credits' },
  { value: 'billing', label: 'Billing', can: 'Invoices and credits. Can see users and activity' },
  { value: 'viewer', label: 'Viewer', can: 'Can see users, activity, support messages and the server' },
];
const labelOf = (role: string) => ROLES.find((r) => r.value === role)?.label ?? role;

type Change = { member: TeamMember; role: AdminRole | null };

const TeamPage: React.FC = () => {
  const { admin } = useAdmin();
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A role to give, or null to reset two-factor sign-in
  const [change, setChange] = useState<Change | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setError(null);
    fetchTeam().then(setTeam).catch((err) => setError(getErrorMessage(err, 'The team could not be loaded')));
  }, []);
  useEffect(load, [load]);

  const confirm = async () => {
    if (!change) return;
    const { member, role } = change;
    setSaving(true);
    try {
      const saved = await (role ? changeRole(member.admin_id, role) : resetMfa(member.admin_id));
      setTeam((prev) => prev?.map((m) => (m.admin_id === saved.admin_id ? saved : m)) ?? null);
      toast.success(role ? `${member.username} is now ${labelOf(role)}` : `Two-factor sign-in reset for ${member.username}`);
      setChange(null);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save the change'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageLayout title="Team" description="What each admin may do, and their two-factor sign-in.">
      {error && <Alert severity="error" action={<Button size="small" color="inherit" onClick={load}>Try again</Button>}>{error}</Alert>}
      <TableContainer sx={cardSx}>
        <Table sx={{ minWidth: 760 }}>
          <TableHead><TableRow>
            <TableCell>Admin</TableCell><TableCell>Account</TableCell><TableCell>Role</TableCell>
            <TableCell>Two-factor sign-in</TableCell><TableCell align="right">Actions</TableCell>
          </TableRow></TableHead>
          <TableBody>
            {!team ? <TableMessage columns={5} loading={!error}>No data</TableMessage> : team.map((member) => {
              const self = member.admin_id === admin?.admin_id;
              const known = ROLES.some((r) => r.value === member.role);
              return (
                <TableRow key={member.admin_id}>
                  <TableCell>
                    <Typography sx={{ fontWeight: 600, fontSize: '0.9rem', color: tokens.ink }}>{member.username}{self ? ' (you)' : ''}</Typography>
                    <Typography sx={{ fontSize: '0.8rem', color: tokens.inkMuted }}>{member.email}</Typography>
                  </TableCell>
                  <TableCell><ToneChip tone={member.is_active ? 'ok' : 'neutral'} label={member.is_active ? 'Active' : 'Inactive'} /></TableCell>
                  <TableCell>
                    <TextField
                      select
                      size="small"
                      value={member.role}
                      disabled={self}
                      sx={{ minWidth: 140 }}
                      slotProps={{ htmlInput: { 'aria-label': `Role of ${member.username}` } }}
                      onChange={(e) => setChange({ member, role: e.target.value as AdminRole })}
                    >
                      {ROLES.map((r) => <MenuItem key={r.value} value={r.value}>{r.label}</MenuItem>)}
                      {!known && <MenuItem value={member.role} disabled>{member.role} (unknown)</MenuItem>}
                    </TextField>
                  </TableCell>
                  <TableCell><ToneChip tone={member.mfa_enabled ? 'ok' : 'warn'} label={member.mfa_enabled ? 'On' : 'Off'} /></TableCell>
                  <TableCell align="right">
                    <Button size="small" color="error" variant="outlined" disabled={self || !member.mfa_enabled} onClick={() => setChange({ member, role: null })}>
                      Reset two-factor
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      <TableContainer sx={cardSx}>
        <Table size="small" aria-label="Roles">
          <TableHead><TableRow><TableCell>Role</TableCell><TableCell>Allows</TableCell></TableRow></TableHead>
          <TableBody>{ROLES.map((r) => <TableRow key={r.value}><TableCell>{r.label}</TableCell><TableCell>{r.can}</TableCell></TableRow>)}</TableBody>
        </Table>
      </TableContainer>

      <Dialog open={Boolean(change)} onClose={saving ? undefined : () => setChange(null)}>
        <DialogTitle>{change?.role ? 'Change role?' : 'Reset two-factor sign-in?'}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {change?.role
              ? `${change.member.username} changes from ${labelOf(change.member.role)} to ${labelOf(change.role)}. This applies at once.`
              : `${change?.member.username} will be signed out everywhere and can sign in with only a password until they set it up again. First make sure the request really comes from them.`}
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setChange(null)} disabled={saving}>Cancel</Button>
          <Button variant="contained" color={change?.role ? 'primary' : 'error'} disabled={saving} onClick={() => void confirm()}>
            {saving ? 'Saving…' : change?.role ? 'Change role' : 'Reset two-factor'}
          </Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
};

export default TeamPage;
