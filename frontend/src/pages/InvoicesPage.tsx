import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  CircularProgress,
  IconButton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { Add as AddIcon, Block as CancelIcon, Download as DownloadIcon, Send as SendIcon } from '@mui/icons-material';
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
  STATUS_STYLE,
} from '../components/invoices/invoiceUi';
import { FilterToggle, RefreshButton, SearchField, TableMessage, ToneChip, Toolbar } from '../components/ui/controls';
import PageLayout from '../components/ui/PageLayout';
import { cardSx, tokens } from '../theme';

type StatusFilter = 'all' | 'unpaid' | 'paid' | 'cancelled';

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
        <ToneChip label={style.label} tone={style.tone} />
      </Tooltip>
    );
  };

  return (
    <PageLayout
      title="Invoices"
      description="Create, send and settle customer invoices."
      actions={
        <>
          <RefreshButton busy={refreshing} onClick={() => void loadInvoices(true)} />
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
            New invoice
          </Button>
        </>
      }
    >
      <Toolbar>
        <SearchField
          label="Search invoices"
          placeholder="Customer, invoice no., order ID or payment ref"
          value={searchTerm}
          onChange={setSearchTerm}
        />
        <FilterToggle
          label="Status"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'unpaid', label: `Unpaid (${counts.unpaid})` },
            { value: 'paid', label: `Paid (${counts.paid})` },
            { value: 'cancelled', label: `Cancelled (${counts.cancelled})` },
            { value: 'all', label: `All (${counts.all})` },
          ]}
        />
      </Toolbar>

      <TableContainer sx={cardSx}>
            <Table sx={{ minWidth: 1080 }}>
              <TableHead>
                <TableRow>
                  <TableCell>Invoice</TableCell>
                  <TableCell>Customer</TableCell>
                  <TableCell>Item</TableCell>
                  <TableCell align="right">
                    Amount
                  </TableCell>
                  <TableCell>Created</TableCell>
                  <TableCell>Due</TableCell>
                  <TableCell>Status</TableCell>
                  <TableCell align="right">
                    Actions
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {loading ? (
                  <TableMessage columns={8} loading />
                ) : filtered.length === 0 ? (
                  <TableMessage columns={8}>No invoices match these filters</TableMessage>
                ) : (
                  filtered.map((inv) => {
                    const unpaid = isUnpaid(inv);
                    const closed = inv.display_status === 'cancelled' || inv.display_status === 'failed';
                    return (
                      <TableRow key={inv.order_id} hover sx={{ '&:last-child td': { borderBottom: 0 } }}>
                        <TableCell>
                          <Typography sx={{ color: tokens.ink, fontSize: '0.9rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
                            {invoiceNumber(inv)}
                          </Typography>
                          <Typography sx={{ fontSize: '0.75rem', color: tokens.inkSubtle }}>
                            {inv.source === 'admin' ? `by ${inv.created_by ?? 'admin'}` : 'customer checkout'}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography sx={{ color: tokens.ink, fontSize: '0.9rem' }}>{inv.customer.name}</Typography>
                          <Typography sx={{ fontSize: '0.8rem', color: tokens.inkMuted }}>
                            {inv.customer.email}
                            {inv.customer.company_name ? ` · ${inv.customer.company_name}` : ''}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography sx={{ color: tokens.ink, fontSize: '0.9rem' }}>{inv.label}</Typography>
                          <Typography sx={{ fontSize: '0.8rem', color: tokens.inkMuted }}>
                            {formatCredits(inv.credits)}
                            {inv.scoped ? ' · scoped' : ''}
                          </Typography>
                        </TableCell>
                        <TableCell sx={{ color: tokens.ink, whiteSpace: 'nowrap' }} align="right">
                          {formatMoney(inv.currency, inv.total)}
                        </TableCell>
                        <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDate(inv.created_at)}</TableCell>
                        <TableCell sx={{ whiteSpace: 'nowrap', color: isOverdue(inv) ? tokens.danger : tokens.inkMuted }}>
                          {formatDate(inv.due_date)}
                        </TableCell>
                        <TableCell>{statusChip(inv)}</TableCell>
                        <TableCell sx={{ whiteSpace: 'nowrap' }} align="right">
                          <Tooltip title={closed ? 'No PDF for a cancelled invoice' : 'Download PDF'}>
                            <span>
                              <IconButton
                                size="small"
                                disabled={closed || downloading === inv.order_id}
                                onClick={() => void handleDownload(inv)}
                                color="primary"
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
                                color="primary"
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
                            sx={{ px: 2, ml: 1, visibility: unpaid ? 'visible' : 'hidden' }}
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
    </PageLayout>
  );
};

export default InvoicesPage;
