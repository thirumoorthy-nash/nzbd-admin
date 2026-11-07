import type { Invoice, InvoiceStatus } from '../../lib/api';

// Shared invoice formatting and styles (mirrors UsersPage look)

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

export const STATUS_STYLE: Record<InvoiceStatus | 'overdue', { label: string; color: string; bg: string }> = {
  draft: { label: 'Not sent', color: '#666', bg: '#f1f1f1' },
  sent: { label: 'Awaiting payment', color: '#b45309', bg: '#fef3c7' },
  overdue: { label: 'Overdue', color: '#b91c1c', bg: '#fee2e2' },
  processing: { label: 'Processing', color: '#4d99cc', bg: 'rgba(232, 246, 255, 0.95)' },
  paid: { label: 'Paid', color: '#15803d', bg: '#dcfce7' },
  cancelled: { label: 'Cancelled', color: '#999', bg: '#f5f5f5' },
  refunded: { label: 'Refunded', color: '#7c3aed', bg: '#ede9fe' },
  failed: { label: 'Failed', color: '#999', bg: '#f5f5f5' },
};

export const pillInputSx = {
  '& .MuiOutlinedInput-root': {
    borderRadius: 2,
    '& fieldset': { borderColor: '#e0e0e0' },
    '&:hover fieldset': { borderColor: '#d0d0d0' },
    '&.Mui-focused fieldset': { borderColor: '#4d99cc', borderWidth: '1px' },
  },
  '& .MuiInputLabel-root.Mui-focused': { color: '#4d99cc' },
};

export const primaryButtonSx = {
  textTransform: 'none',
  fontWeight: 600,
  borderRadius: 10,
  px: 3,
  bgcolor: '#4d99cc',
  boxShadow: 'none',
  '&:hover': { bgcolor: '#3d89bc', boxShadow: 'none' },
} as const;

export const outlinedButtonSx = {
  textTransform: 'none',
  fontWeight: 600,
  borderRadius: 10,
  px: 3,
  color: '#4d99cc',
  borderColor: '#4d99cc',
  '&:hover': { borderColor: '#3d89bc', bgcolor: 'rgba(232, 246, 255, 0.95)' },
} as const;

export const dangerButtonSx = {
  textTransform: 'none',
  fontWeight: 600,
  borderRadius: 10,
  px: 3,
  bgcolor: '#1a1a1a',
  boxShadow: 'none',
  '&:hover': { bgcolor: '#333', boxShadow: 'none' },
} as const;

export const TRANSFER_MODES: { value: string; label: string }[] = [
  { value: 'neft', label: 'NEFT' },
  { value: 'rtgs', label: 'RTGS' },
  { value: 'imps', label: 'IMPS' },
  { value: 'upi', label: 'UPI' },
  { value: 'wire', label: 'International wire' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
];
