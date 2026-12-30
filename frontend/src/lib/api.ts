import axios, { AxiosError } from 'axios';
import type { ServerHistory, ServerRange, ServerSnapshot } from './serverTypes';

const TOKEN_KEY = 'nzbd-admin:token';
const ADMIN_KEY = 'nzbd-admin:admin';

export interface AdminInfo {
  admin_id: string;
  username: string;
  email: string;
}

export interface AdminUser {
  user_id: string;
  username: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  company_name?: string | null;
  phone_number?: string | null;
  is_active: boolean;
  email_verified: boolean;
  created_at?: string | null;
  last_login_at?: string | null;
  last_seen_at?: string | null;
  is_online: boolean;
  notification_sent?: boolean | null;
}

// Admin sessions live only for the browser tab
export const session = {
  getToken: (): string | null => sessionStorage.getItem(TOKEN_KEY),
  getAdmin: (): AdminInfo | null => {
    try {
      const raw = sessionStorage.getItem(ADMIN_KEY);
      return raw ? (JSON.parse(raw) as AdminInfo) : null;
    } catch {
      return null;
    }
  },
  save: (token: string, admin: AdminInfo): void => {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(ADMIN_KEY, JSON.stringify(admin));
  },
  clear: (): void => {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(ADMIN_KEY);
  },
};

const api = axios.create({ baseURL: `${import.meta.env.VITE_API_BASE_URL ?? ''}/api/admin` });

api.interceptors.request.use((config) => {
  const token = session.getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    const isLogin = error.config?.url?.includes('/auth/login');
    if (!isLogin && (error.response?.status === 401 || error.response?.status === 403)) {
      session.clear();
      window.location.assign('/login');
    }
    return Promise.reject(error);
  }
);

export const getErrorMessage = (error: unknown, fallback: string): string => {
  if (axios.isAxiosError(error)) {
    const detail = (error.response?.data as { detail?: unknown } | undefined)?.detail;
    if (typeof detail === 'string') return detail;
    // Structured errors from the main API, e.g. { code, message }
    if (detail && typeof detail === 'object' && 'message' in detail) {
      const message = (detail as { message?: unknown }).message;
      if (typeof message === 'string') return message;
    }
    if (Array.isArray(detail)) {
      const msgs = detail
        .map((d) => (d && typeof d === 'object' && 'msg' in d ? String(d.msg) : ''))
        .filter(Boolean);
      if (msgs.length) return msgs.join('; ').replace(/Value error, /g, '');
    }
    if (!error.response) return 'Cannot reach the admin server';
  }
  return fallback;
};

export const login = async (username: string, password: string) => {
  const form = new URLSearchParams({ username, password });
  const { data } = await api.post<{ access_token: string; admin: AdminInfo }>(
    '/auth/login',
    form
  );
  session.save(data.access_token, data.admin);
  return data.admin;
};

export const logout = async (): Promise<void> => {
  await api.post('/auth/logout', undefined, { timeout: 8000 });
  session.clear();
};

export const fetchUsers = async (): Promise<AdminUser[]> => {
  const { data } = await api.get<{ users: AdminUser[]; total: number }>('/users');
  return data.users;
};

export const setUserActive = async (
  userId: string,
  isActive: boolean,
  notify = false
): Promise<AdminUser> => {
  const { data } = await api.patch<AdminUser>(
    `/users/${encodeURIComponent(userId)}/status`,
    { is_active: isActive, notify }
  );
  return data;
};

// ── Invoices ────────────────────────────────────────────────────────────────

export type InvoicePurchaseType = 'bundle' | 'topup' | 'custom' | 'credits';
export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'cancelled' | 'refunded' | 'processing' | 'failed';
export type TransferMode = 'neft' | 'rtgs' | 'imps' | 'upi' | 'wire' | 'cheque' | 'other';

export interface InvoiceCatalog {
  plans: { plan_id: string; name: string; price_usd: number; credits: number; projects?: number }[];
  topups: { topup_id: string; name: string; price_usd: number; credits: number }[];
  services: {
    service_id: string;
    service_name: string;
    price_usd?: number | null;
    credits?: number | null;
    requires_service_id?: string | null;
  }[];
  packs: { pack_id: string; label: string; description?: string | null }[];
  usd_inr_rate: number;
  gst_rate: number;
  bank_configured: boolean;
}

export interface InvoiceLineIn {
  service_id?: string;
  pack_id?: string;
}

export interface InvoiceDraft {
  user_id: string;
  purchase_type: InvoicePurchaseType;
  billing_country: string;
  plan_id?: string;
  topup_id?: string;
  lines?: InvoiceLineIn[];
  credits?: number;
  amount?: number;
  label?: string;
  gstin?: string;
  due_date?: string;
  note?: string;
}

export interface InvoicePreview {
  currency: 'INR' | 'USD';
  lines: { label: string; detail?: string | null; amount: number; credits?: number | null }[];
  subtotal: number;
  discount: number;
  tax: number;
  gst_rate?: number | null;
  total: number;
  credits: number;
  scoped: boolean;
  founding_discount_applied: boolean;
}

export interface Invoice {
  order_id: string;
  status: string;
  display_status: InvoiceStatus;
  source: 'admin' | 'checkout' | string;
  customer: { user_id: string; name: string; email?: string | null; company_name?: string | null };
  label: string;
  currency: 'INR' | 'USD';
  total: number;
  credits: number;
  scoped: boolean;
  created_at?: string | null;
  due_date?: string | null;
  note?: string | null;
  created_by?: string | null;
  sent_at?: string | null;
  sent_to?: string | null;
  sent_count: number;
  paid_at?: string | null;
  invoice_number?: string | null;
  payment_reference?: string | null;
  paid_on?: string | null;
  amount_received?: number | null;
  transfer_mode?: string | null;
  recorded_by?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  reference: string;
}

export interface MarkPaidInput {
  payment_reference: string;
  paid_on: string;
  amount_received: number;
  transfer_mode: TransferMode;
  note?: string;
  accept_amount_mismatch: boolean;
  notify: boolean;
}

export const fetchInvoiceCatalog = async (): Promise<InvoiceCatalog> =>
  (await api.get<InvoiceCatalog>('/invoices/catalog')).data;

export const fetchInvoices = async (): Promise<{ items: Invoice[]; counts: Record<string, number> }> =>
  (await api.get<{ items: Invoice[]; total: number; counts: Record<string, number> }>('/invoices')).data;

export const previewInvoice = async (draft: InvoiceDraft): Promise<InvoicePreview> =>
  (await api.post<InvoicePreview>('/invoices/preview', draft)).data;

export const createInvoice = async (draft: InvoiceDraft): Promise<Invoice> =>
  (await api.post<Invoice>('/invoices', draft)).data;

export const sendInvoice = async (orderId: string, toEmail?: string, message?: string) =>
  (
    await api.post<{ invoice: Invoice; email_sent: boolean; sent_to: string }>(
      `/invoices/${encodeURIComponent(orderId)}/send`,
      { to_email: toEmail || null, message: message || null }
    )
  ).data;

export const markInvoicePaid = async (orderId: string, input: MarkPaidInput) =>
  (
    await api.post<{ invoice: Invoice; credits_granted_now: boolean; email_sent: boolean | null }>(
      `/invoices/${encodeURIComponent(orderId)}/mark-paid`,
      input
    )
  ).data;

export const cancelInvoice = async (orderId: string, reason: string): Promise<Invoice> =>
  (await api.post<Invoice>(`/invoices/${encodeURIComponent(orderId)}/cancel`, { reason })).data;

export const downloadInvoicePdf = async (orderId: string): Promise<void> => {
  const res = await api.get<Blob>(`/invoices/${encodeURIComponent(orderId)}/pdf`, { responseType: 'blob' });
  const disposition = String(res.headers['content-disposition'] ?? '');
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `NASHZERO-${orderId}.pdf`;
  const url = URL.createObjectURL(res.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// ── User activity ───────────────────────────────────────────────────────────

export type ActivityStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'replaced' | 'other';
export type ActivityPhase = 'context' | 'massing' | 'passive' | 'active' | 'other';
export type ActivityView = 'all' | 'active' | 'failed';

export interface RunRef {
  source: string;
  run_id: string;
}

export interface ActivityItem {
  id: string;
  source: string;
  user_id: string;
  project_id?: string | null;
  project_name?: string | null;
  phase: ActivityPhase;
  trigger: string;
  choice?: string | null;
  status: ActivityStatus;
  raw_status: string;
  stage?: string | null;
  progress_pct?: number | null;
  error?: string | null;
  started_at?: string | null;
  updated_at?: string | null;
  finished_at?: string | null;
  details: Record<string, string>;
  /** Set while the run can be stopped */
  stop?: RunRef | null;
}

export interface ActivityList {
  items: ActivityItem[];
  truncated: boolean;
  unavailable: string[];
}

export interface ActivityFilters {
  userId: string | null;
  view: ActivityView;
  phase: 'all' | Exclude<ActivityPhase, 'other'>;
  days: number;
}

export const fetchActivity = async ({ userId, view, phase, days }: ActivityFilters): Promise<ActivityList> =>
  (await api.get<ActivityList>('/activity', { params: { user_id: userId ?? undefined, view, phase, days } })).data;

export const stopRun = async (run: RunRef): Promise<{ run_id: string; status: 'stopped' | 'stopping' }> =>
  (await api.post('/activity/stop', run)).data;

export async function fetchServerSnapshot(signal: AbortSignal): Promise<ServerSnapshot | null> {
  return (await api.get<ServerSnapshot | null>('/server/snapshot', { signal })).data;
}

export async function fetchServerHistory(range: ServerRange, signal: AbortSignal): Promise<ServerHistory> {
  return (await api.get<ServerHistory>('/server/history', { params: { range }, signal })).data;
}

export interface AdminAuditItem {
  id: string;
  admin_id: string | null;
  admin_name: string | null;
  action: string;
  target: string | null;
  at: string;
  result: 'pending' | 'succeeded' | 'failed' | 'partial';
  ip: string | null;
}

export interface AuditFilters {
  action: string;
  result: string;
  admin_id: string;
  target: string;
}

export async function fetchAdminAudit(filters: AuditFilters, before: string | null, signal: AbortSignal) {
  const params = Object.fromEntries(Object.entries({ ...filters, before }).filter(([, value]) => value));
  return (await api.get<{ items: AdminAuditItem[]; next_before: string | null }>('/audit', { params, signal })).data;
}
