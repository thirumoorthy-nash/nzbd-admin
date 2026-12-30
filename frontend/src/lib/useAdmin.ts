import { useMemo, useSyncExternalStore } from 'react';
import { session } from './api';

/** The signed-in admin. `can` only hides what the API would refuse; the API decides. */
export const useAdmin = () => {
  const raw = useSyncExternalStore(session.subscribe, session.readAdmin);
  return useMemo(() => {
    const admin = session.getAdmin();
    return { admin, can: (permission: string) => Boolean(admin?.permissions?.includes(permission)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- raw is the stored admin
  }, [raw]);
};
