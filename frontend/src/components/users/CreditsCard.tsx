import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import toast from 'react-hot-toast';
import { adjustCredits, fetchWallet, getErrorMessage, type Wallet } from '../../lib/api';
import { useAdmin } from '../../lib/useAdmin';
import { formatDateTime } from '../../lib/users';
import { tokens } from '../../theme';
import { TableMessage } from '../ui/controls';

const amount = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const TYPES: Record<string, string> = { grant: 'Added', spend: 'Used', refund: 'Refunded', reversal: 'Removed' };

const AdjustDialog: React.FC<{ userId: string; name: string; balance: number; onClose: () => void; onDone: () => void }> = ({
  userId, name, balance, onClose, onDone,
}) => {
  // One ID per form: sending it again after a timeout cannot add the credits twice
  const [id] = useState(() => crypto.randomUUID());
  const [credits, setCredits] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = Number(credits);
  const valid = credits.trim() !== '' && Number.isFinite(change) && change !== 0 && reason.trim().length >= 3;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await adjustCredits(userId, { adjustment_id: id, credits: change, reason: reason.trim() });
      toast.success(`New balance: ${amount(result.balance)} credits`);
      onDone();
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'The credits could not be changed'));
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="xs">
      <Box component="form" onSubmit={submit}>
        <DialogTitle>Adjust credits</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Typography sx={{ color: tokens.inkMuted }}>{name} has {amount(balance)} general credits.</Typography>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label="Change"
            helperText="For example 50 to add, -50 to remove"
            value={credits}
            onChange={(e) => setCredits(e.target.value)}
            autoFocus
            slotProps={{ htmlInput: { inputMode: 'text' } }}
          />
          <TextField
            label="Reason"
            helperText="Saved with your name. The user does not see it."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            multiline
            slotProps={{ htmlInput: { maxLength: 500 } }}
          />
          {valid && <Typography sx={{ color: tokens.ink }}>New balance: about {amount(balance + change)} credits</Typography>}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={!valid || saving}>
            {saving ? 'Saving…' : change < 0 ? 'Remove credits' : 'Add credits'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
};

const CreditsCard: React.FC<{ userId: string; name: string }> = ({ userId, name }) => {
  const { can } = useAdmin();
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState(false);

  const load = useCallback(() => {
    setError(null);
    fetchWallet(userId).then(setWallet).catch((err) => setError(getErrorMessage(err, 'Credits could not be loaded')));
  }, [userId]);
  useEffect(load, [load]);

  if (error) return <Alert severity="error" action={<Button size="small" color="inherit" onClick={load}>Try again</Button>}>{error}</Alert>;
  const scoped = Object.entries(wallet?.service_credits ?? {});

  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
        <Box sx={{ mr: 'auto' }}>
          <Typography sx={{ fontWeight: 700, fontSize: '1.25rem', color: tokens.ink }}>
            {wallet ? `${amount(wallet.balance)} credits` : 'Loading credits…'}
          </Typography>
          {wallet && (
            <Typography sx={{ fontSize: '0.85rem', color: tokens.inkMuted }}>
              {amount(wallet.total_purchased)} bought · {amount(wallet.total_used)} used
              {scoped.length > 0 && ` · For one service only: ${scoped.map(([id, value]) => `${id} ${amount(value)}`).join(', ')}`}
            </Typography>
          )}
        </Box>
        {can('credits.write') && <Button variant="outlined" disabled={!wallet} onClick={() => setAdjusting(true)}>Adjust credits</Button>}
      </Box>
      <TableContainer>
        <Table size="small" sx={{ minWidth: 640 }} aria-label="Recent credit changes">
          <TableHead><TableRow>
            <TableCell>Time</TableCell><TableCell>Type</TableCell><TableCell align="right">Credits</TableCell>
            <TableCell align="right">Balance after</TableCell><TableCell>Details</TableCell>
          </TableRow></TableHead>
          <TableBody>
            {!wallet ? <TableMessage columns={5} loading /> : wallet.transactions.length === 0 ? (
              <TableMessage columns={5}>No credit changes yet</TableMessage>
            ) : wallet.transactions.map((t) => (
              <TableRow key={t.transaction_id}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDateTime(t.created_at) ?? '—'}</TableCell>
                <TableCell>{TYPES[t.type] ?? t.type}</TableCell>
                <TableCell align="right">{t.credits > 0 ? '+' : ''}{amount(t.credits)}</TableCell>
                <TableCell align="right">{t.balance_after == null ? '—' : amount(t.balance_after)}</TableCell>
                <TableCell>{t.reason ? `${t.reason} (${t.adjusted_by})` : t.description ?? '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {adjusting && wallet && (
        <AdjustDialog userId={userId} name={name} balance={wallet.balance} onClose={() => setAdjusting(false)} onDone={load} />
      )}
    </>
  );
};

export default CreditsCard;
