import React, { useEffect, useState } from 'react';
import { Autocomplete, TextField } from '@mui/material';
import { type AdminUser, fetchUserPage } from '../../lib/api';
import { useDebounced } from '../../lib/useDebounced';
import { fullName } from '../../lib/users';

interface Props {
  label: string;
  placeholder: string;
  value: AdminUser | null;
  onChange: (user: AdminUser | null) => void;
  disabled?: boolean;
}

const labelOf = (user: AdminUser) => `${fullName(user)} · ${user.email}`;

/** Finds a user on the server, so the page never loads the whole user list. */
const UserPicker: React.FC<Props> = ({ label, placeholder, value, onChange, disabled }) => {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [options, setOptions] = useState<AdminUser[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  // The chosen user's own label is not a search
  const term = useDebounced(value && input === labelOf(value) ? '' : input.trim());

  useEffect(() => {
    if (!open) return undefined;
    const controller = new AbortController();
    setState('loading');
    fetchUserPage({ q: term, limit: 20 }, controller.signal)
      .then((page) => {
        setOptions(page.users);
        setState('idle');
      })
      .catch(() => {
        if (!controller.signal.aborted) setState('failed');
      });
    return () => controller.abort();
  }, [open, term]);

  return (
    <Autocomplete
      options={options}
      value={value}
      inputValue={input}
      open={open}
      disabled={disabled}
      loading={state === 'loading'}
      noOptionsText={state === 'failed' ? 'Users could not be loaded' : 'No users found'}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      onChange={(_, user) => onChange(user)}
      onInputChange={(_, text) => setInput(text)}
      getOptionLabel={labelOf}
      getOptionKey={(user) => user.user_id}
      isOptionEqualToValue={(a, b) => a.user_id === b.user_id}
      filterOptions={(found) => found}
      renderInput={(props) => <TextField {...props} label={label} placeholder={placeholder} />}
      sx={{ flex: '1 1 260px' }}
    />
  );
};

export default UserPicker;
