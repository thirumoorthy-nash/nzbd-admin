import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  cancelInvoice,
  getErrorMessage,
  Invoice,
  markInvoicePaid,
  sendInvoice,
  TransferMode,
} from '../../lib/api';
import {
  dangerButtonSx,
  formatCredits,
  formatMoney,
  invoiceNumber,
  pillInputSx,
  primaryButtonSx,
  todayIso,
  TRANSFER_MODES,
} from './invoiceUi';

interface ActionProps {
  invoice: Invoice | null;
  onClose: () => void;
  onDone: (invoice: Invoice) => void;
}

const checkboxSx = { '&.Mui-checked': { color: '#4d99cc' } };

// ── Record payment (grants the invoice's credits) ───────────────────────────

export const RecordPaymentDialog: React.FC<ActionProps> = ({ invoice, onClose, onDone }) => {
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(todayIso());
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<TransferMode>('neft');
  const [note, setNote] = useState('');
  const [acceptMismatch, setAcceptMismatch] = useState(false);
  const [notify, setNotify] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!invoice) return;
    setReference('');
    setPaidOn(todayIso());
    setAmount(String(invoice.total));
    setMode(invoice.currency === 'INR' ? 'neft' : 'wire');
    setNote('');
    setAcceptMismatch(false);
    setNotify(true);
    setConfirming(false);
    setError(null);
  }, [invoice]);

  if (!invoice) return null;

  const received = Number(amount);
  const mismatch = received > 0 && Math.abs(received - invoice.total) > 1;
  const futureDate = paidOn > todayIso();
  const valid = reference.trim().length >= 3 && received > 0 && Boolean(paidOn) && !futureDate && (!mismatch || acceptMismatch);

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await markInvoicePaid(invoice.order_id, {
        payment_reference: reference.trim(),
        paid_on: paidOn,
        amount_received: received,
        transfer_mode: mode,
        note: note.trim() || undefined,
        accept_amount_mismatch: acceptMismatch,
        notify,
      });
      const who = result.invoice.customer.name;
      if (!result.credits_granted_now) {
        toast.success('This invoice was already paid; no credits were added again');
      } else if (result.email_sent === false) {
        toast.error(`${formatCredits(result.invoice.credits)} added for ${who}, but the receipt email could not be sent`);
      } else {
        toast.success(
          `${formatCredits(result.invoice.credits)} added for ${who}${result.email_sent ? ' · receipt emailed' : ''}`
        );
      }
      onDone(result.invoice);
      onClose();
    } catch (err) {
      setConfirming(false);
      setError(getErrorMessage(err, 'Failed to record payment'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" PaperProps={{ sx: { borderRadius: 3, p: 1 } }}>
      <DialogTitle sx={{ color: '#1a1a1a', fontWeight: 600 }}>Record payment</DialogTitle>
      <DialogContent>
        <Box sx={{ border: '1px solid #e0e0e0', borderRadius: 2, p: 2, mb: 2, bgcolor: '#fafcfe' }}>
          <Typography sx={{ fontWeight: 600, color: '#1a1a1a' }}>
            {invoice.customer.name} · {invoice.label}
          </Typography>
          <Typography sx={{ color: '#666', fontSize: '0.9rem' }}>
            {invoiceNumber(invoice)} · Amount due <strong>{formatMoney(invoice.currency, invoice.total)}</strong> ·
            Reference {invoice.reference}
          </Typography>
        </Box>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}
        {confirming ? (
          <DialogContentText>
            Add <strong>{formatCredits(invoice.credits)}</strong>
            {invoice.scoped ? ' (scoped service credits)' : ''} to <strong>{invoice.customer.name}</strong>'s wallet
            for payment <strong>{reference.trim()}</strong> of{' '}
            <strong>{formatMoney(invoice.currency, received)}</strong> received on {paidOn}? This cannot be undone
            from the admin portal.
          </DialogContentText>
        ) : (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
            <TextField
              label="Payment reference (UTR / transaction ID)"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              inputProps={{ maxLength: 120 }}
              autoFocus
              sx={pillInputSx}
            />
            <Box sx={{ display: 'flex', gap: 2 }}>
              <TextField
                label="Paid on"
                type="date"
                value={paidOn}
                onChange={(e) => setPaidOn(e.target.value)}
                InputLabelProps={{ shrink: true }}
                inputProps={{ max: todayIso() }}
                error={futureDate}
                helperText={futureDate ? 'Cannot be in the future' : ' '}
                sx={{ ...pillInputSx, flex: 1 }}
              />
              <TextField
                select
                label="Method"
                value={mode}
                onChange={(e) => setMode(e.target.value as TransferMode)}
                helperText=" "
                sx={{ ...pillInputSx, flex: 1 }}
              >
                {TRANSFER_MODES.map((m) => (
                  <MenuItem key={m.value} value={m.value}>
                    {m.label}
                  </MenuItem>
                ))}
              </TextField>
            </Box>
            <TextField
              label={`Amount received (${invoice.currency})`}
              type="number"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputProps={{ min: 0, step: 0.01 }}
              sx={pillInputSx}
            />
            {mismatch && (
              <Alert severity="warning">
                Received {formatMoney(invoice.currency, received)} but the invoice total is{' '}
                {formatMoney(invoice.currency, invoice.total)}.
                <FormControlLabel
                  control={<Checkbox size="small" checked={acceptMismatch} onChange={(e) => setAcceptMismatch(e.target.checked)} sx={checkboxSx} />}
                  label="Accept the difference (e.g. bank charges) and still add the full credits"
                  sx={{ display: 'flex', mt: 0.5 }}
                />
              </Alert>
            )}
            <TextField
              label="Note (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              multiline
              minRows={2}
              inputProps={{ maxLength: 1000 }}
              sx={pillInputSx}
            />
            <FormControlLabel
              control={<Checkbox checked={notify} onChange={(e) => setNotify(e.target.checked)} sx={checkboxSx} />}
              label={
                <Typography sx={{ fontSize: '0.9rem', color: '#666' }}>
                  Email the paid invoice to {invoice.customer.email ?? 'the customer'}
                </Typography>
              }
            />
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button
          onClick={confirming ? () => setConfirming(false) : onClose}
          disabled={saving}
          sx={{ textTransform: 'none', color: '#666' }}
        >
          {confirming ? 'Back' : 'Cancel'}
        </Button>
        {confirming ? (
          <Button onClick={() => void submit()} variant="contained" disabled={saving} sx={primaryButtonSx}>
            {saving ? <CircularProgress size={18} sx={{ color: '#fff' }} /> : `Yes, add ${formatCredits(invoice.credits)}`}
          </Button>
        ) : (
          <Button onClick={() => setConfirming(true)} variant="contained" disabled={!valid} sx={primaryButtonSx}>
            Continue
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};

// ── Send / resend by email ──────────────────────────────────────────────────

export const SendInvoiceDialog: React.FC<ActionProps> = ({ invoice, onClose, onDone }) => {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!invoice) return;
    setEmail(invoice.customer.email ?? '');
    setMessage('');
  }, [invoice]);

  if (!invoice) return null;
  const paid = invoice.status === 'paid';
  const emailValid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());

  const submit = async () => {
    setSaving(true);
    try {
      const result = await sendInvoice(invoice.order_id, email.trim(), message.trim());
      if (result.email_sent) toast.success(`${paid ? 'Invoice' : 'Proforma'} emailed to ${result.sent_to}`);
      else toast.error('The email could not be sent. Check the SMTP settings and try again.');
      onDone(result.invoice);
      if (result.email_sent) onClose();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to send invoice'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" PaperProps={{ sx: { borderRadius: 3, p: 1 } }}>
      <DialogTitle sx={{ color: '#1a1a1a', fontWeight: 600 }}>
        {paid ? 'Email paid invoice' : invoice.sent_count ? 'Resend proforma invoice' : 'Send proforma invoice'}
      </DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>
          {invoiceNumber(invoice)} for <strong>{formatMoney(invoice.currency, invoice.total)}</strong> will be sent as a
          PDF attachment{paid ? '.' : ', with the bank details and payment reference.'}
          {invoice.sent_at && !paid ? ` Last sent to ${invoice.sent_to}.` : ''}
        </DialogContentText>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <TextField
            label="Send to"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={email !== '' && !emailValid}
            sx={pillInputSx}
          />
          <TextField
            label="Message (optional)"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            multiline
            minRows={3}
            inputProps={{ maxLength: 2000 }}
            sx={pillInputSx}
          />
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={saving} sx={{ textTransform: 'none', color: '#666' }}>
          Cancel
        </Button>
        <Button onClick={() => void submit()} variant="contained" disabled={!emailValid || saving} sx={primaryButtonSx}>
          {saving ? <CircularProgress size={18} sx={{ color: '#fff' }} /> : 'Send'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

// ── Cancel an unpaid invoice ────────────────────────────────────────────────

export const CancelInvoiceDialog: React.FC<ActionProps> = ({ invoice, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (invoice) setReason('');
  }, [invoice]);

  if (!invoice) return null;

  const submit = async () => {
    setSaving(true);
    try {
      const updated = await cancelInvoice(invoice.order_id, reason.trim());
      toast.success(`${invoiceNumber(invoice)} cancelled`);
      onDone(updated);
      onClose();
    } catch (err) {
      toast.error(
        axios.isAxiosError(err) && err.response?.status === 409
          ? getErrorMessage(err, 'This invoice can no longer be cancelled')
          : getErrorMessage(err, 'Failed to cancel invoice')
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} PaperProps={{ sx: { borderRadius: 3, p: 1 } }}>
      <DialogTitle sx={{ color: '#1a1a1a', fontWeight: 600 }}>Cancel invoice?</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>
          {invoiceNumber(invoice)} for <strong>{invoice.customer.name}</strong> (
          {formatMoney(invoice.currency, invoice.total)}) will be closed and no credits will be added. The customer
          will no longer be able to download its proforma.
        </DialogContentText>
        <TextField
          label="Reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          fullWidth
          autoFocus
          inputProps={{ maxLength: 500 }}
          sx={pillInputSx}
        />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={saving} sx={{ textTransform: 'none', color: '#666' }}>
          Keep invoice
        </Button>
        <Button onClick={() => void submit()} variant="contained" disabled={reason.trim().length < 3 || saving} sx={dangerButtonSx}>
          {saving ? <CircularProgress size={18} sx={{ color: '#fff' }} /> : 'Cancel invoice'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
