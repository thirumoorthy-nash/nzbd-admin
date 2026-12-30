import type { Invoice, InvoiceStatus } from '../../lib/api';
import type { Tone } from '../../theme';

// Shared invoice formatting

export const formatMoney = (currency: string, amount: number | null | undefined) => {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency: currency === 'INR' ? 'INR' : 'USD',
    maximumFractionDigits: 2,
  }).format(amount);
};

export const formatCredits = (credits: number) =>
  `${credits.toLocaleString(undefined, { maximumFractionDigits: 0 })} credits`;

export const formatDate = (value?: string | null) => {
  if (!value) return '—';
  // Date-only strings (YYYY-MM-DD) are calendar dates; don't shift them by timezone
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const addDaysIso = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const invoiceNumber = (invoice: Invoice) => invoice.invoice_number || `PF-${invoice.order_id}`;

export const isOverdue = (invoice: Invoice) =>
  (invoice.display_status === 'draft' || invoice.display_status === 'sent') &&
  Boolean(invoice.due_date) &&
  String(invoice.due_date) < todayIso();

export const STATUS_STYLE: Record<InvoiceStatus | 'overdue', { label: string; tone: Tone }> = {
  draft: { label: 'Not sent', tone: 'neutral' },
  sent: { label: 'Awaiting payment', tone: 'warn' },
  overdue: { label: 'Overdue', tone: 'danger' },
  processing: { label: 'Processing', tone: 'info' },
  paid: { label: 'Paid', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  refunded: { label: 'Refunded', tone: 'info' },
  failed: { label: 'Failed', tone: 'neutral' },
};

export const TRANSFER_MODES: { value: string; label: string }[] = [
  { value: 'neft', label: 'NEFT' },
  { value: 'rtgs', label: 'RTGS' },
  { value: 'imps', label: 'IMPS' },
  { value: 'upi', label: 'UPI' },
  { value: 'wire', label: 'International wire' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
];
