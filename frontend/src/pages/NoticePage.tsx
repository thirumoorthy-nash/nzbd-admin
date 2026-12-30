import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, MenuItem, TextField, Typography } from '@mui/material';
import toast from 'react-hot-toast';
import PageLayout from '../components/ui/PageLayout';
import { type Announcement, clearAnnouncement, fetchAnnouncement, getErrorMessage, publishAnnouncement } from '../lib/api';
import { formatDateTime } from '../lib/users';
import { cardSx, tokens } from '../theme';

// datetime-local values are in the admin's own time zone; the API gets UTC
const toUtc = (local: string) => (local ? new Date(local).toISOString() : null);

const NoticePage: React.FC = () => {
  const [current, setCurrent] = useState<Announcement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');
  const [level, setLevel] = useState<Announcement['level']>('warning');
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchAnnouncement()
      .then((found) => { setCurrent(found); setLoaded(true); })
      .catch((err) => setError(getErrorMessage(err, 'The notice could not be loaded')));
  }, []);
  useEffect(load, [load]);

  const run = async (action: () => Promise<Announcement | null>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      setCurrent(await action());
      toast.success(done);
    } catch (err) {
      setError(getErrorMessage(err, 'The notice could not be saved'));
    } finally {
      setBusy(false);
    }
  };

  const publish = (event: React.FormEvent) => {
    event.preventDefault();
    void run(() => publishAnnouncement({ message: message.trim(), level, starts_at: toUtc(starts), ends_at: toUtc(ends) }), 'Notice published');
  };

  const now = Date.now();
  const state = !current ? '' : current.ends_at && new Date(current.ends_at).getTime() <= now ? 'Ended'
    : new Date(current.starts_at).getTime() > now ? 'Scheduled' : 'Showing now';

  return (
    <PageLayout title="Notice" description="A message at the top of the main app for every user, for example about maintenance.">
      {error && <Alert severity="error" action={<Button size="small" color="inherit" onClick={load}>Reload</Button>}>{error}</Alert>}
      <Box component="section" sx={{ ...cardSx, p: 3 }}>
        <Typography component="h2" sx={{ fontWeight: 700, color: tokens.ink, mb: 1 }}>Current notice</Typography>
        {!current ? <Typography sx={{ color: tokens.inkMuted }}>{loaded ? 'No notice is set.' : 'Loading…'}</Typography> : (
          <>
            <Alert severity={current.level} sx={{ mb: 1 }}>{current.message}</Alert>
            <Typography sx={{ color: tokens.inkMuted, fontSize: '0.85rem', mb: 2 }}>
              {state} · from {formatDateTime(current.starts_at)} {current.ends_at ? `to ${formatDateTime(current.ends_at)}` : 'until removed'} · by {current.updated_by}
            </Typography>
            <Button color="error" variant="outlined" disabled={busy} onClick={() => void run(async () => { await clearAnnouncement(); return null; }, 'Notice removed')}>
              Remove notice
            </Button>
          </>
        )}
      </Box>
      <Box component="form" onSubmit={publish} sx={{ ...cardSx, p: 3, display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-start' }}>
        <Typography component="h2" sx={{ fontWeight: 700, color: tokens.ink }}>{current ? 'Replace it' : 'New notice'}</Typography>
        <TextField label="Message" fullWidth multiline value={message} onChange={(e) => setMessage(e.target.value)} helperText={`${message.length} of 300 characters`} slotProps={{ htmlInput: { maxLength: 300 } }} />
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
          <TextField select label="Type" value={level} onChange={(e) => setLevel(e.target.value as Announcement['level'])} sx={{ minWidth: 160 }}>
            <MenuItem value="warning">Warning</MenuItem>
            <MenuItem value="info">Information</MenuItem>
          </TextField>
          <TextField type="datetime-local" label="Start" helperText="Empty: now" value={starts} onChange={(e) => setStarts(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
          <TextField type="datetime-local" label="End" helperText="Empty: until removed" value={ends} onChange={(e) => setEnds(e.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
        </Box>
        <Button type="submit" variant="contained" disabled={busy || message.trim().length < 3}>Publish to all users</Button>
      </Box>
    </PageLayout>
  );
};

export default NoticePage;
