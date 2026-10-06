import axios, { AxiosError } from 'axios';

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
