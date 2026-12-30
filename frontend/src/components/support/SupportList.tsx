import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Collapse, Link as MuiLink, MenuItem, TextField, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  addSupportNote,
  fetchAssignees,
  fetchSupport,
  getErrorMessage,
  type SupportMessage,
  type SupportPage,
  type SupportState,
  updateSupport,
} from '../../lib/api';
import { useAdmin } from '../../lib/useAdmin';
import { formatDateTime } from '../../lib/users';
import { cardSx, dataFont, type Tone, tokens } from '../../theme';
import { ToneChip } from '../ui/controls';

export const STATES: { value: SupportState; label: string; tone: Tone }[] = [
  { value: 'open', label: 'Open', tone: 'warn' },
  { value: 'in_progress', label: 'In progress', tone: 'info' },
  { value: 'resolved', label: 'Resolved', tone: 'ok' },
];
const TOPICS: Record<string, string> = {
  question: 'Question',
  problem: "Something isn't working",
  account: 'Account and sign-in',
  feedback: 'Feedback or idea',
};
const mutedSx = { fontSize: '0.85rem', color: tokens.inkMuted };

const replyLink = (message: SupportMessage) =>
  `mailto:${encodeURIComponent(message.email ?? '')}?subject=${encodeURIComponent(`Re: ${message.subject} (${message.reference})`)}`;

interface CardProps {
  message: SupportMessage;
  assignees: { admin_id: string; username: string }[];
  canEdit: boolean;
  showUser: boolean;
  onChange: (message: SupportMessage) => void;
}

const MessageCard: React.FC<CardProps> = ({ message, assignees, canEdit, showUser, onChange }) => {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const state = STATES.find((s) => s.value === message.state) ?? STATES[0];
  const detailsId = `message-${message.id}`;

  const save = async (request: Promise<SupportMessage>, done: string) => {
    setSaving(true);
    try {
      onChange(await request);
      toast.success(done);
      return true;
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save the change'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const submitNote = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await save(addSupportNote(message.reference, note.trim()), 'Note added')) setNote('');
  };

  // An assignee who can no longer work on messages still shows by name
  const people = message.assignee_id && !assignees.some((a) => a.admin_id === message.assignee_id)
    ? [...assignees, { admin_id: message.assignee_id, username: message.assignee_name ?? message.assignee_id }]
    : assignees;

  return (
    <Box component="article" sx={{ ...cardSx, p: 2 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
        <Box sx={{ flex: '1 1 320px', minWidth: 0 }}>
          <Typography component="h3" sx={{ fontWeight: 700, color: tokens.ink, overflowWrap: 'anywhere' }}>
            {message.subject}
          </Typography>
          <Typography sx={mutedSx}>
            {TOPICS[message.topic] ?? message.topic} · {formatDateTime(message.created_at)} ·{' '}
            <Box component="span" sx={{ fontFamily: dataFont }}>{message.reference}</Box>
          </Typography>
          {showUser && (
            <MuiLink component={Link} to={`/users/${encodeURIComponent(message.user_id)}`} sx={{ fontSize: '0.85rem' }}>
              {message.email ?? message.user_id}
            </MuiLink>
          )}
        </Box>
        {message.delivery !== 'sent' && <ToneChip tone="danger" label="Email not sent" />}
        <ToneChip tone={state.tone} label={state.label} />
        {message.assignee_name && <Typography sx={mutedSx}>{message.assignee_name}</Typography>}
        <Button size="small" variant="outlined" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={detailsId}>
          {open ? 'Hide' : 'View'}
        </Button>
      </Box>
      <Collapse in={open} unmountOnExit id={detailsId}>
        <Box sx={{ mt: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: tokens.ink, maxWidth: '75ch' }}>
            {message.message}
          </Typography>
          {message.user_agent && <Typography sx={{ ...mutedSx, overflowWrap: 'anywhere' }}>Browser: {message.user_agent}</Typography>}
          {message.delivery !== 'sent' && (
            <Alert severity="warning">This message never reached the support inbox. Reply from here.</Alert>
          )}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'flex-end' }}>
            {canEdit && (
              <>
                <TextField
                  select
                  label="Status"
                  value={message.state}
                  disabled={saving}
                  sx={{ minWidth: 160 }}
                  onChange={(e) => void save(updateSupport(message.reference, { state: e.target.value as SupportState }), 'Status changed')}
                >
                  {STATES.map((s) => <MenuItem key={s.value} value={s.value}>{s.label}</MenuItem>)}
                </TextField>
                <TextField
                  select
                  label="Assigned to"
                  value={message.assignee_id ?? ''}
                  disabled={saving}
                  sx={{ minWidth: 180 }}
                  slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
                  onChange={(e) => void save(updateSupport(message.reference, { assignee_id: e.target.value }), 'Assignee changed')}
                >
                  <MenuItem value="">Nobody</MenuItem>
                  {people.map((a) => <MenuItem key={a.admin_id} value={a.admin_id}>{a.username}</MenuItem>)}
                </TextField>
              </>
            )}
            {message.email && <Button variant="contained" href={replyLink(message)}>Reply by email</Button>}
          </Box>
          <Box>
            <Typography component="h4" sx={{ fontWeight: 700, color: tokens.ink, mb: 1 }}>Team notes</Typography>
            {message.notes.length === 0 && <Typography sx={mutedSx}>No notes yet. The user never sees notes.</Typography>}
            {message.notes.map((n) => (
              <Box key={`${n.at}${n.by}`} sx={{ mb: 1 }}>
                <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: tokens.ink }}>{n.text}</Typography>
                <Typography sx={mutedSx}>{n.by} · {formatDateTime(n.at)}</Typography>
              </Box>
            ))}
            {canEdit && (
              <Box component="form" onSubmit={submitNote} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, mt: 1.5, alignItems: 'flex-end' }}>
                <TextField
                  label="Add a note"
                  multiline
                  maxRows={6}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  sx={{ flex: '1 1 320px' }}
                  slotProps={{ htmlInput: { maxLength: 2000 } }}
                />
                <Button type="submit" variant="outlined" disabled={saving || !note.trim()}>Save note</Button>
              </Box>
            )}
          </Box>
        </Box>
      </Collapse>
    </Box>
  );
};

export interface SupportFilters {
  state?: SupportState;
  undelivered?: boolean;
  user_id?: string;
  q?: string;
}

interface ListProps {
  filters: SupportFilters;
  /** Changes when the page asks for a fresh list */
  revision?: number;
  showUser?: boolean;
  onCounts?: (counts: SupportPage['counts']) => void;
}

const SupportList: React.FC<ListProps> = ({ filters, revision = 0, showUser = true, onCounts }) => {
  const { can } = useAdmin();
  const canEdit = can('support.write');
  const { state, undelivered, user_id, q } = filters;
  const [items, setItems] = useState<SupportMessage[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [assignees, setAssignees] = useState<{ admin_id: string; username: string }[]>([]);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (before?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const page = await fetchSupport({ state, undelivered: undelivered || undefined, user_id, q: q || undefined, before }, controller.signal);
      if (controller.signal.aborted) return;
      setItems((prev) => (before ? [...prev, ...page.items] : page.items));
      setNext(page.next_before);
      onCounts?.(page.counts);
    } catch (err) {
      if (!controller.signal.aborted) setError(getErrorMessage(err, 'Support messages could not be loaded'));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [state, undelivered, user_id, q, onCounts]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load, revision]);

  useEffect(() => {
    if (canEdit) fetchAssignees().then(setAssignees).catch(() => undefined);
  }, [canEdit]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {error && <Alert severity="error" action={<Button size="small" color="inherit" onClick={() => void load()}>Try again</Button>}>{error}</Alert>}
      {items.map((message) => (
        <MessageCard
          key={message.id}
          message={message}
          assignees={assignees}
          canEdit={canEdit}
          showUser={showUser}
          onChange={(changed) => setItems((prev) => prev.map((m) => (m.id === changed.id ? changed : m)))}
        />
      ))}
      {!busy && !error && items.length === 0 && <Typography sx={{ ...mutedSx, py: 3, textAlign: 'center' }}>No support messages here</Typography>}
      {busy && <CircularProgress size={28} aria-label="Loading messages" sx={{ alignSelf: 'center', my: 2 }} />}
      {next && !busy && <Button onClick={() => void load(next)}>Load older messages</Button>}
    </Box>
  );
};

export default SupportList;
