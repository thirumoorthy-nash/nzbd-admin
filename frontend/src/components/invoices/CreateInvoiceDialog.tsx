import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  MenuItem,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import toast from 'react-hot-toast';
import {
  AdminUser,
  createInvoice,
  getErrorMessage,
  Invoice,
  InvoiceCatalog,
  InvoiceDraft,
  InvoiceLineIn,
  InvoicePreview,
  InvoicePurchaseType,
  previewInvoice,
  sendInvoice,
} from '../../lib/api';
import { addDaysIso, formatCredits, formatMoney, pillInputSx, primaryButtonSx } from './invoiceUi';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (invoice: Invoice) => void;
  users: AdminUser[];
  catalog: InvoiceCatalog | null;
}

interface ServiceOption {
  key: string;
  label: string;
  group: string;
  line: InvoiceLineIn;
}

const fullName = (u: AdminUser) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username;
const GSTIN_RE = /^[0-9A-Z]{15}$/;

const CreateInvoiceDialog: React.FC<Props> = ({ open, onClose, onCreated, users, catalog }) => {
  const [customer, setCustomer] = useState<AdminUser | null>(null);
  const [type, setType] = useState<InvoicePurchaseType>('credits');
  const [country, setCountry] = useState<'IN' | 'US'>('IN');
  const [planId, setPlanId] = useState('');
  const [topupId, setTopupId] = useState('');
  const [serviceLines, setServiceLines] = useState<ServiceOption[]>([]);
  const [credits, setCredits] = useState('');
  const [amount, setAmount] = useState('');
  const [label, setLabel] = useState('');
  const [gstin, setGstin] = useState('');
  const [dueDate, setDueDate] = useState(addDaysIso(15));
  const [note, setNote] = useState('');
  const [sendNow, setSendNow] = useState(true);
  const [preview, setPreview] = useState<InvoicePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const previewSeq = useRef(0);

  useEffect(() => {
    if (!open) return;
    setCustomer(null);
    setType('credits');
    setCountry('IN');
    setPlanId('');
    setTopupId('');
    setServiceLines([]);
    setCredits('');
    setAmount('');
    setLabel('');
    setGstin('');
    setDueDate(addDaysIso(15));
    setNote('');
    setSendNow(true);
    setPreview(null);
    setPreviewError(null);
  }, [open]);

  const serviceOptions = useMemo<ServiceOption[]>(() => {
    if (!catalog) return [];
    return [
      ...catalog.packs.map((p) => ({ key: `pack:${p.pack_id}`, label: p.label, group: 'Packs', line: { pack_id: p.pack_id } })),
      ...catalog.services.map((s) => ({
        key: `svc:${s.service_id}`,
        label: `${s.service_name} (${s.service_id})`,
        group: 'Individual services',
        line: { service_id: s.service_id },
      })),
    ];
  }, [catalog]);

  const gstinValue = gstin.trim().toUpperCase();
  const gstinInvalid = country === 'IN' && gstinValue !== '' && !GSTIN_RE.test(gstinValue);

  const draft = useMemo<InvoiceDraft | null>(() => {
    if (!customer) return null;
    const base: InvoiceDraft = {
      user_id: customer.user_id,
      purchase_type: type,
      billing_country: country,
      gstin: country === 'IN' && gstinValue && !gstinInvalid ? gstinValue : undefined,
      due_date: dueDate || undefined,
      note: note.trim() || undefined,
    };
    if (type === 'bundle') return planId ? { ...base, plan_id: planId } : null;
    if (type === 'topup') return topupId ? { ...base, topup_id: topupId } : null;
    if (type === 'custom') return serviceLines.length ? { ...base, lines: serviceLines.map((o) => o.line) } : null;
    const c = Number(credits);
    const a = Number(amount);
    if (!(c > 0) || !(a > 0)) return null;
    return { ...base, credits: c, amount: a, label: label.trim() || undefined };
  }, [customer, type, country, planId, topupId, serviceLines, credits, amount, label, gstinValue, gstinInvalid, dueDate, note]);

  // Live pricing from the API (same rules as checkout), debounced
  useEffect(() => {
    if (!open || !draft) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    const seq = ++previewSeq.current;
    setPreviewing(true);
    const timer = window.setTimeout(async () => {
      try {
        const result = await previewInvoice(draft);
        if (seq === previewSeq.current) {
          setPreview(result);
          setPreviewError(null);
        }
      } catch (err) {
        if (seq === previewSeq.current) {
          setPreview(null);
          setPreviewError(getErrorMessage(err, 'Could not price this invoice'));
        }
      } finally {
        if (seq === previewSeq.current) setPreviewing(false);
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [open, draft]);

  const handleCreate = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      let invoice = await createInvoice(draft);
      if (sendNow) {
        try {
          const result = await sendInvoice(invoice.order_id);
          invoice = result.invoice;
          if (result.email_sent) toast.success(`Invoice created and emailed to ${result.sent_to}`);
          else toast.error('Invoice created, but the email could not be sent. Use Send to retry.');
        } catch (err) {
          toast.error(`Invoice created, but sending failed: ${getErrorMessage(err, 'unknown error')}`);
        }
      } else {
        toast.success('Invoice created');
      }
      onCreated(invoice);
      onClose();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to create invoice'));
    } finally {
      setSaving(false);
    }
  };

  const currency = country === 'IN' ? 'INR' : 'USD';

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="md" PaperProps={{ sx: { borderRadius: 3, p: 1 } }}>
      <DialogTitle sx={{ color: '#1a1a1a', fontWeight: 600 }}>New invoice</DialogTitle>
      <DialogContent>
        {catalog && !catalog.bank_configured && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            Bank transfer details are not configured on the API server, so invoices cannot be created yet.
          </Alert>
        )}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1.2fr 1fr' }, gap: 3, pt: 1 }}>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <Autocomplete
              options={users}
              value={customer}
              onChange={(_, v) => setCustomer(v)}
              getOptionLabel={(u) => `${fullName(u)} · ${u.email}`}
              isOptionEqualToValue={(a, b) => a.user_id === b.user_id}
              filterOptions={(opts, state) => {
                const t = state.inputValue.trim().toLowerCase();
                if (!t) return opts.slice(0, 50);
                return opts
                  .filter((u) =>
                    [fullName(u), u.username, u.email, u.company_name, u.user_id]
                      .filter(Boolean)
                      .some((f) => String(f).toLowerCase().includes(t))
                  )
                  .slice(0, 50);
              }}
              renderOption={(props, u) => (
                <li {...props} key={u.user_id}>
                  <Box>
                    <Typography sx={{ fontSize: '0.9rem', color: '#1a1a1a' }}>{fullName(u)}</Typography>
                    <Typography sx={{ fontSize: '0.8rem', color: '#666' }}>
                      {u.email}
                      {u.company_name ? ` · ${u.company_name}` : ''}
                    </Typography>
                  </Box>
                </li>
              )}
              renderInput={(params) => <TextField {...params} label="Customer" sx={pillInputSx} />}
            />

            <ToggleButtonGroup
              exclusive
              size="small"
              value={type}
              onChange={(_, v: InvoicePurchaseType | null) => v && setType(v)}
              sx={{ flexWrap: 'wrap', '& .MuiToggleButton-root': { textTransform: 'none', fontWeight: 600, color: '#666', '&.Mui-selected': { bgcolor: 'rgba(232, 246, 255, 0.95)', color: '#4d99cc' } } }}
            >
              <ToggleButton value="credits">Custom credits</ToggleButton>
              <ToggleButton value="bundle">Plan</ToggleButton>
              <ToggleButton value="topup">Top-up</ToggleButton>
              <ToggleButton value="custom">Service credits</ToggleButton>
            </ToggleButtonGroup>

            <TextField
              select
              label="Billing country"
              value={country}
              onChange={(e) => setCountry(e.target.value as 'IN' | 'US')}
              sx={pillInputSx}
              helperText={country === 'IN' ? `Invoiced in INR with ${Math.round((catalog?.gst_rate ?? 0.18) * 100)}% GST` : 'Invoiced in USD, no GST'}
            >
              <MenuItem value="IN">India (INR)</MenuItem>
              <MenuItem value="US">Outside India (USD)</MenuItem>
            </TextField>

            {type === 'bundle' && (
              <TextField select label="Plan" value={planId} onChange={(e) => setPlanId(e.target.value)} sx={pillInputSx}>
                {(catalog?.plans ?? []).map((p) => (
                  <MenuItem key={p.plan_id} value={p.plan_id}>
                    {p.name} · {formatCredits(p.credits)} · ${p.price_usd.toLocaleString()}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {type === 'topup' && (
              <TextField select label="Top-up" value={topupId} onChange={(e) => setTopupId(e.target.value)} sx={pillInputSx}>
                {(catalog?.topups ?? []).map((t) => (
                  <MenuItem key={t.topup_id} value={t.topup_id}>
                    {t.name} · {formatCredits(t.credits)} · ${t.price_usd.toLocaleString()}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {type === 'custom' && (
              <Autocomplete
                multiple
                options={serviceOptions}
                groupBy={(o) => o.group}
                value={serviceLines}
                onChange={(_, v) => setServiceLines(v)}
                getOptionLabel={(o) => o.label}
                isOptionEqualToValue={(a, b) => a.key === b.key}
                renderInput={(params) => (
                  <TextField {...params} label="Services / packs" helperText="Credits are scoped to these services" sx={pillInputSx} />
                )}
              />
            )}
            {type === 'credits' && (
              <>
                <Box sx={{ display: 'flex', gap: 2 }}>
                  <TextField
                    label="Credits"
                    type="number"
                    value={credits}
                    onChange={(e) => setCredits(e.target.value)}
                    inputProps={{ min: 1, step: 1 }}
                    sx={{ ...pillInputSx, flex: 1 }}
                  />
                  <TextField
                    label={`Price before tax (${currency})`}
                    type="number"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    inputProps={{ min: 0, step: 0.01 }}
                    sx={{ ...pillInputSx, flex: 1 }}
                  />
                </Box>
                <TextField
                  label="Line description (optional)"
                  placeholder={credits ? `${Number(credits).toLocaleString()} NASHZERO credits` : 'e.g. Enterprise credits pack'}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  inputProps={{ maxLength: 120 }}
                  sx={pillInputSx}
                />
              </>
            )}

            {country === 'IN' && (
              <TextField
                label="Customer GSTIN (optional)"
                value={gstin}
                onChange={(e) => setGstin(e.target.value.toUpperCase())}
                error={gstinInvalid}
                helperText={gstinInvalid ? 'GSTIN must be 15 letters/digits' : ' '}
                inputProps={{ maxLength: 15 }}
                sx={pillInputSx}
              />
            )}
            <Box sx={{ display: 'flex', gap: 2 }}>
              <TextField
                label="Due date"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
                sx={{ ...pillInputSx, flex: 1 }}
              />
            </Box>
            <TextField
              label="Internal note (not on the invoice)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              multiline
              minRows={2}
              inputProps={{ maxLength: 1000 }}
              sx={pillInputSx}
            />
          </Box>

          <Box
            sx={{
              border: '1px solid #e0e0e0',
              borderRadius: 3,
              p: 2.5,
              bgcolor: '#fafcfe',
              alignSelf: 'start',
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
          >
            <Typography sx={{ fontWeight: 600, color: '#1a1a1a', mb: 0.5 }}>Summary</Typography>
            {!draft ? (
              <Typography sx={{ color: '#999', fontSize: '0.9rem' }}>
                Choose a customer and what to invoice to see the total.
              </Typography>
            ) : previewing && !preview ? (
              <CircularProgress size={20} sx={{ color: '#4d99cc' }} />
            ) : previewError ? (
              <Alert severity="error">{previewError}</Alert>
            ) : preview ? (
              <>
                {preview.lines.map((ln, i) => (
                  <Box key={i} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
                    <Box>
                      <Typography sx={{ fontSize: '0.9rem', color: '#1a1a1a' }}>{ln.label}</Typography>
                      {ln.detail && <Typography sx={{ fontSize: '0.8rem', color: '#666' }}>{ln.detail}</Typography>}
                    </Box>
                    <Typography sx={{ fontSize: '0.9rem', color: '#1a1a1a', whiteSpace: 'nowrap' }}>
                      {formatMoney(preview.currency, ln.amount)}
                    </Typography>
                  </Box>
                ))}
                <Divider sx={{ my: 1 }} />
                {[
                  ['Subtotal', preview.subtotal],
                  ...(preview.discount > 0 ? [['Founding discount', -preview.discount] as [string, number]] : []),
                  ...(preview.tax > 0 ? [[`GST @ ${Math.round((preview.gst_rate ?? 0) * 100)}%`, preview.tax] as [string, number]] : []),
                ].map(([k, v]) => (
                  <Box key={String(k)} sx={{ display: 'flex', justifyContent: 'space-between', color: '#666', fontSize: '0.9rem' }}>
                    <span>{k}</span>
                    <span>{formatMoney(preview.currency, Number(v))}</span>
                  </Box>
                ))}
                <Box sx={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: '#1a1a1a', mt: 0.5 }}>
                  <span>Total due</span>
                  <span>{formatMoney(preview.currency, preview.total)}</span>
                </Box>
                <Alert severity="info" icon={false} sx={{ mt: 1, bgcolor: 'rgba(232, 246, 255, 0.95)', color: '#1a1a1a' }}>
                  <strong>{formatCredits(preview.credits)}</strong>
                  {preview.scoped ? ' (scoped to the selected services)' : ''} will be added when you record the payment.
                </Alert>
              </>
            ) : null}
          </Box>
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: 'wrap', gap: 1 }}>
        <FormControlLabel
          control={<Checkbox checked={sendNow} onChange={(e) => setSendNow(e.target.checked)} sx={{ '&.Mui-checked': { color: '#4d99cc' } }} />}
          label={<Typography sx={{ fontSize: '0.9rem', color: '#666' }}>Email the proforma to {customer?.email ?? 'the customer'} now</Typography>}
          sx={{ mr: 'auto' }}
        />
        <Button onClick={onClose} disabled={saving} sx={{ textTransform: 'none', color: '#666' }}>
          Cancel
        </Button>
        <Button
          onClick={() => void handleCreate()}
          variant="contained"
          disabled={!draft || !preview || previewing || saving || gstinInvalid || catalog?.bank_configured === false}
          sx={primaryButtonSx}
        >
          {saving ? <CircularProgress size={18} sx={{ color: '#fff' }} /> : sendNow ? 'Create & send' : 'Create invoice'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default CreateInvoiceDialog;
