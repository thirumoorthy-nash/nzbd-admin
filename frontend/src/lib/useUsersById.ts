import { useEffect, useMemo, useState } from 'react';
import { type AdminUser, fetchUsersByIds } from './api';

const REFRESH_MS = 60_000;

/** The users behind a page's IDs. Without them (request failed) rows show the ID. */
export const useUsersById = (ids: Iterable<string | null | undefined>): Map<string, AdminUser> => {
  const key = [...new Set([...ids].filter(Boolean))].sort().join(',');
  const [users, setUsers] = useState<AdminUser[]>([]);

  useEffect(() => {
    if (!key) return undefined;
    let current = true;
    const load = () =>
      fetchUsersByIds(key.split(','))
        .then((found) => current && setUsers(found))
        .catch(() => undefined);
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [key]);

  return useMemo(() => new Map(users.map((user) => [user.user_id, user])), [users]);
};
