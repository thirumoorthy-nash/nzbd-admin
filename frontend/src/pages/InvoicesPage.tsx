import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  InputAdornment,
  Paper,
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
} from '@mui/material';
import {
  Add as AddIcon,
  Block as CancelIcon,
  Download as DownloadIcon,
  Refresh as RefreshIcon,
  Search as SearchIcon,
  Send as SendIcon,
} from '@mui/icons-material';
import toast from 'react-hot-toast';
import {
  AdminUser,
  downloadInvoicePdf,
  fetchInvoiceCatalog,
  fetchInvoices,
  fetchUsers,
  getErrorMessage,
  Invoice,
  InvoiceCatalog,
} from '../lib/api';
import CreateInvoiceDialog from '../components/invoices/CreateInvoiceDialog';
import { CancelInvoiceDialog, RecordPaymentDialog, SendInvoiceDialog } from '../components/invoices/InvoiceActionDialogs';
import {
  formatCredits,
  formatDate,
  formatMoney,
  invoiceNumber,
  isOverdue,
  primaryButtonSx,
  STATUS_STYLE,
} from '../components/invoices/invoiceUi';

type StatusFilter = 'all' | 'unpaid' | 'paid' | 'cancelled';

const headCellSx = { fontWeight: 600, color: '#1a1a1a', fontSize: '0.95rem', py: 2, whiteSpace: 'nowrap' };
const bodyCellSx = { py: 2, color: '#666', fontSize: '0.95rem' };
const iconButtonSx = { color: '#4d99cc', '&.Mui-disabled': { color: '#c8d9e4' } };

const isUnpaid = (inv: Invoice) => inv.display_status === 'draft' || inv.display_status === 'sent';

const InvoicesPage: React.FC = () => {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [catalog, setCatalog] = useState<InvoiceCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('unpaid');
  const [createOpen, setCreateOpen] = useState(false);
  const [payInvoice, setPayInvoice] = useState<Invoice | null>(null);
  const [sendTarget, setSendTarget] = useState<Invoice | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Invoice | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);

  const loadInvoices = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      setInvoices((await fetchInvoices()).items);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to load invoices'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadInvoices();
    // Customer list and catalog feed the New invoice dialog
    fetchUsers().then(setUsers).catch(() => undefined);
    fetchInvoiceCatalog()
      .then(setCatalog)
      .catch((err) => toast.error(getErrorMessage(err, 'Failed to load the price catalog')));
  }, [loadInvoices]);

  const upsert = (updated: Invoice) =>
    setInvoices((prev) => {
      const exists = prev.some((i) => i.order_id === updated.order_id);
      return exists ? prev.map((i) => (i.order_id === updated.order_id ? updated : i)) : [updated, ...prev];
    });

  const counts = useMemo(
    () => ({
      all: invoices.length,
      unpaid: invoices.filter(isUnpaid).length,
      paid: invoices.filter((i) => i.display_status === 'paid').length,
      cancelled: invoices.filter((i) => i.display_status === 'cancelled').length,
    }),
    [invoices]
  );

  const filtered = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (statusFilter === 'unpaid' && !isUnpaid(inv)) return false;
      if (statusFilter === 'paid' && inv.display_status !== 'paid') return false;
      if (statusFilter === 'cancelled' && inv.display_status !== 'cancelled') return false;
      if (!term) return true;
      return [
        inv.order_id,
        inv.invoice_number,
        inv.customer.name,
        inv.customer.email,
        inv.customer.company_name,
        inv.payment_reference,
        inv.label,
      ]
        .filter(Boolean)
        .some((f) => String(f).toLowerCase().includes(term));
    });
  }, [invoices, searchTerm, statusFilter]);

  const handleDownload = async (inv: Invoice) => {
    setDownloading(inv.order_id);
    try {
      await downloadInvoicePdf(inv.order_id);
    } catch {
      toast.error('Failed to download the invoice PDF');
    } finally {
      setDownloading(null);
    }
  };

  const statusChip = (inv: Invoice) => {
    const key = isOverdue(inv) ? 'overdue' : inv.display_status;
    const style = STATUS_STYLE[key] ?? STATUS_STYLE.failed;
    const tip =
      inv.display_status === 'paid'
        ? `Ref ${inv.payment_reference ?? '—'} · paid ${formatDate(inv.paid_on ?? inv.paid_at)}${inv.recorded_by ? ` · recorded by ${inv.recorded_by}` : ''}`
        : inv.display_status === 'cancelled'
          ? `Cancelled: ${inv.cancel_reason ?? ''}`
          : inv.sent_at
            ? `Sent ${formatDate(inv.sent_at)} to ${inv.sent_to}${inv.sent_count > 1 ? ` (${inv.sent_count}×)` : ''}`
            : 'Not emailed yet';
    return (
      <Tooltip title={tip}>
        <Chip label={style.label} size="small" sx={{ fontWeight: 600, color: style.color, bgcolor: style.bg }} />
      </Tooltip>
    );
  };

  return (
    <Box sx={{ pt: 'var(--header-height)', height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <Typography
        variant="h4"
        sx={{ fontWeight: 600, mb: 2, mt: 1, color: '#4d99cc', textAlign: 'center', fontSize: '1.50rem', flexShrink: 0 }}
      >
        Invoices
      </Typography>

      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', border: '1px solid #e0e0e0' }}>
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
            placeholder="Search by customer, invoice no., order ID or payment ref"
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
            onChange={(_, v: StatusFilter | null) => v && setStatusFilter(v)}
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
            <ToggleButton value="unpaid">Unpaid ({counts.unpaid})</ToggleButton>
            <ToggleButton value="paid">Paid ({counts.paid})</ToggleButton>
            <ToggleButton value="cancelled">Cancelled ({counts.cancelled})</ToggleButton>
            <ToggleButton value="all">All ({counts.all})</ToggleButton>
          </ToggleButtonGroup>
          <Tooltip title="Refresh invoices">
            <span>
              <IconButton
                onClick={() => void loadInvoices(true)}
                disabled={refreshing}
                aria-label="Refresh invoices"
                sx={{
                  width: 44,
                  height: 44,
                  border: '1px solid #dbeaf3',
                  bgcolor: 'rgba(245, 249, 253, 0.92)',
                  color: '#4d99cc',
                  '&:hover': { bgcolor: 'rgba(232, 246, 255, 0.95)', borderColor: '#b8d8ea' },
                }}
              >
                {refreshing ? <CircularProgress size={18} sx={{ color: '#4d99cc' }} /> : <RefreshIcon fontSize="small" />}
              </IconButton>
            </span>
          </Tooltip>
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)} sx={{ ...primaryButtonSx, height: 44 }}>
            New invoice
          </Button>
        </Box>

        <Box sx={{ flex: 1, minHeight: 0, p: { xs: 2, md: 4 }, pt: 2, overflowY: 'auto' }}>
          <TableContainer component={Paper} sx={{ borderRadius: 3, boxShadow: '0 1px 3px rgba(0,0,0,0.1)', border: '1px solid #e0e0e0' }}>
            <Table sx={{ minWidth: 1080 }}>
              <TableHead>
                <TableRow>
                  <TableCell sx={headCellSx}>Invoice</TableCell>
                  <TableCell sx={headCellSx}>Customer</TableCell>
                  <TableCell sx={headCellSx}>Item</TableCell>
                  <TableCell sx={headCellSx} align="right">
                    Amount
                  </TableCell>
                  <TableCell sx={headCellSx}>Created</TableCell>
                  <TableCell sx={headCellSx}>Due</TableCell>
                  <TableCell sx={headCellSx}>Status</TableCell>
                  <TableCell sx={headCellSx} align="right">
                    Actions
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={8} align="center" sx={{ py: 4 }}>
                      <CircularProgress sx={{ color: '#4d99cc' }} />
                    </TableCell>
                  </TableRow>
                ) : filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} align="center" sx={{ py: 4, color: '#666' }}>
                      No invoices found
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.map((inv) => {
                    const unpaid = isUnpaid(inv);
                    const closed = inv.display_status === 'cancelled' || inv.display_status === 'failed';
                    return (
                      <TableRow key={inv.order_id} hover sx={{ '&:last-child td': { borderBottom: 0 } }}>
                        <TableCell sx={bodyCellSx}>
                          <Typography sx={{ color: '#1a1a1a', fontSize: '0.9rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {invoiceNumber(inv)}
                          </Typography>
                          <Typography sx={{ fontSize: '0.75rem', color: '#999' }}>
                            {inv.source === 'admin' ? `by ${inv.created_by ?? 'admin'}` : 'customer checkout'}
                          </Typography>
                        </TableCell>
                        <TableCell sx={bodyCellSx}>
                          <Typography sx={{ color: '#1a1a1a', fontSize: '0.9rem' }}>{inv.customer.name}</Typography>
                          <Typography sx={{ fontSize: '0.8rem', color: '#666' }}>
                            {inv.customer.email}
                            {inv.customer.company_name ? ` · ${inv.customer.company_name}` : ''}
                          </Typography>
                        </TableCell>
                        <TableCell sx={bodyCellSx}>
                          <Typography sx={{ color: '#1a1a1a', fontSize: '0.9rem' }}>{inv.label}</Typography>
                          <Typography sx={{ fontSize: '0.8rem', color: '#666' }}>
                            {formatCredits(inv.credits)}
                            {inv.scoped ? ' · scoped' : ''}
                          </Typography>
                        </TableCell>
                        <TableCell sx={{ ...bodyCellSx, color: '#1a1a1a', whiteSpace: 'nowrap' }} align="right">
                          {formatMoney(inv.currency, inv.total)}
                        </TableCell>
                        <TableCell sx={{ ...bodyCellSx, whiteSpace: 'nowrap' }}>{formatDate(inv.created_at)}</TableCell>
                        <TableCell sx={{ ...bodyCellSx, whiteSpace: 'nowrap', color: isOverdue(inv) ? '#b91c1c' : '#666' }}>
                          {formatDate(inv.due_date)}
                        </TableCell>
                        <TableCell sx={bodyCellSx}>{statusChip(inv)}</TableCell>
                        <TableCell sx={{ ...bodyCellSx, whiteSpace: 'nowrap' }} align="right">
                          <Tooltip title={closed ? 'No PDF for a cancelled invoice' : 'Download PDF'}>
                            <span>
                              <IconButton
                                size="small"
                                disabled={closed || downloading === inv.order_id}
                                onClick={() => void handleDownload(inv)}
                                sx={iconButtonSx}
                                aria-label="Download PDF"
                              >
                                {downloading === inv.order_id ? <CircularProgress size={16} /> : <DownloadIcon fontSize="small" />}
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Tooltip title={inv.display_status === 'paid' ? 'Email paid invoice' : 'Email proforma'}>
                            <span>
                              <IconButton
                                size="small"
                                disabled={closed || inv.display_status === 'refunded'}
                                onClick={() => setSendTarget(inv)}
                                sx={iconButtonSx}
                                aria-label="Send invoice"
                              >
                                <SendIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Tooltip title={unpaid ? 'Cancel invoice' : ''}>
                            <span>
                              <IconButton
                                size="small"
                                disabled={!unpaid}
                                onClick={() => setCancelTarget(inv)}
                                sx={{ ...iconButtonSx, color: '#999' }}
                                aria-label="Cancel invoice"
                              >
                                <CancelIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Button
                            size="small"
                            variant="contained"
                            disabled={!unpaid}
                            onClick={() => setPayInvoice(inv)}
                            sx={{ ...primaryButtonSx, px: 2, ml: 1, visibility: unpaid ? 'visible' : 'hidden' }}
                          >
                            Record payment
                          </Button>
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

      <CreateInvoiceDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(inv) => {
          upsert(inv);
          setStatusFilter('unpaid');
        }}
        users={users}
        catalog={catalog}
      />
      <RecordPaymentDialog invoice={payInvoice} onClose={() => setPayInvoice(null)} onDone={upsert} />
      <SendInvoiceDialog invoice={sendTarget} onClose={() => setSendTarget(null)} onDone={upsert} />
      <CancelInvoiceDialog invoice={cancelTarget} onClose={() => setCancelTarget(null)} onDone={upsert} />
    </Box>
  );
};

export default InvoicesPage;
