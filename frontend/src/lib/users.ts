import type { AdminUser } from './api';

export const fullName = (user: AdminUser) =>
  [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username;

export const formatDateTime = (value?: string | null) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};
