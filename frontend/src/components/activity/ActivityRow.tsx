import React, { useState } from 'react';
import { Box, Button, Collapse, IconButton, LinearProgress, TableCell, TableRow, Typography } from '@mui/material';
import { ExpandMore as ExpandIcon } from '@mui/icons-material';
import toast from 'react-hot-toast';
import type { ActivityItem, AdminUser } from '../../lib/api';
import { copyText } from '../../lib/clipboard';
import { useAdmin } from '../../lib/useAdmin';
import { formatDateTime, fullName } from '../../lib/users';
import { dataFont, tokens } from '../../theme';
import { ToneChip } from '../ui/controls';
import { formatDuration, isSilent, PHASE, statusOf } from './activityUi';

interface Props {
  item: ActivityItem;
  user?: AdminUser;
  now: number;
  onStop: (item: ActivityItem) => void;
}

export const ACTIVITY_COLUMNS = 7;
const primarySx = { fontSize: '0.9rem', fontWeight: 600, color: tokens.ink };
const secondarySx = { fontSize: '0.8rem', color: tokens.inkMuted };

const ActivityRow: React.FC<Props> = ({ item, user, now, onStop }) => {
  const { can } = useAdmin();
  const [open, setOpen] = useState(false);
  const status = statusOf(item);
  const silent = isSilent(item, now);
  const detailsId = `details-${item.id}`;

  const facts: [string, string][] = [
    ['Run type', item.trigger],
    ['User ID', item.user_id || '—'],
    ['Project ID', item.project_id ?? '—'],
    ['Recorded status', item.raw_status],
    ...(item.updated_at ? [['Last update', formatDateTime(item.updated_at) ?? '—'] as [string, string]] : []),
    ...(item.finished_at ? [['Finished', formatDateTime(item.finished_at) ?? '—'] as [string, string]] : []),
    ...Object.entries(item.details),
  ];

  const copyDetails = async () => {
    const lines = [
      ...(item.choice ? [['Selected', item.choice]] : []),
      ['Phase', PHASE[item.phase]],
      ['Started', item.started_at ?? '—'],
      ...(item.stage ? [['Stage', item.stage]] : []),
      ...facts,
      ...(item.error ? [['Error', item.error]] : []),
    ];
    try {
      await copyText(lines.map(([k, v]) => `${k}: ${v}`).join('\n'));
      toast.success('Details copied');
    } catch {
      toast.error('Could not copy the details');
    }
  };

  return (
    <>
      <TableRow sx={{ '& > td': { borderBottom: open ? 0 : undefined, verticalAlign: 'top' } }}>
        <TableCell>
          <Typography sx={primarySx}>{user ? fullName(user) : item.user_id || 'Unknown user'}</Typography>
          <Typography sx={secondarySx}>{user ? `${user.email}${user.is_online ? ' · Online' : ''}` : ''}</Typography>
        </TableCell>
        <TableCell sx={{ minWidth: 240, maxWidth: 380 }}>
          <Typography sx={{ ...primarySx, overflowWrap: 'anywhere' }}>{item.choice ?? item.trigger}</Typography>
          <Typography sx={secondarySx}>{item.project_name ?? item.project_id ?? 'No project'}</Typography>
        </TableCell>
        <TableCell>{PHASE[item.phase]}</TableCell>
        <TableCell sx={{ minWidth: 200, maxWidth: 380 }}>
          <ToneChip tone={status.tone} label={status.label} />
          {item.stage && <Typography sx={{ ...secondarySx, mt: 0.5 }}>{item.stage}</Typography>}
          {item.progress_pct != null && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5 }}>
              <LinearProgress
                variant="determinate"
                value={item.progress_pct}
                aria-label="Progress"
                sx={{ flex: 1, height: 6, borderRadius: 3 }}
              />
              <Typography sx={secondarySx}>{Math.round(item.progress_pct)}%</Typography>
            </Box>
          )}
          {silent && (
            <Typography sx={{ ...secondarySx, mt: 0.5, color: tokens.warn }}>
              No update since {formatDateTime(item.updated_at ?? item.started_at)}. It may have stopped.
            </Typography>
          )}
          {item.error && (
            <Typography
              sx={{
                ...secondarySx,
                mt: 0.5,
                color: tokens.danger,
                overflowWrap: 'anywhere',
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {item.error}
            </Typography>
          )}
        </TableCell>
        <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDateTime(item.started_at ?? item.finished_at) ?? '—'}</TableCell>
        <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatDuration(item, now)}</TableCell>
        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
          {item.stop && can('runs.stop') && (
            <Button size="small" color="error" variant="outlined" onClick={() => onStop(item)} sx={{ mr: 1 }}>
              Stop
            </Button>
          )}
          <IconButton
            size="small"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={open ? 'Hide details' : 'Show details'}
          >
            <ExpandIcon sx={{ transform: open ? 'rotate(180deg)' : 'none' }} />
          </IconButton>
        </TableCell>
      </TableRow>
      <TableRow>
        <TableCell id={detailsId} colSpan={ACTIVITY_COLUMNS} sx={{ py: 0, borderBottom: open ? undefined : 0 }} style={{ paddingTop: 0, paddingBottom: 0 }}>
          <Collapse in={open} unmountOnExit>
            <Box sx={{ mb: 2, p: 2, borderRadius: tokens.radiusSm, bgcolor: tokens.surfaceSoft }}>
              {item.error && (
                <Box sx={{ mb: 2 }}>
                  <Typography sx={{ ...primarySx, color: tokens.danger }}>Error</Typography>
                  <Typography sx={{ fontFamily: `${dataFont} !important`, fontSize: '0.82rem', color: tokens.ink, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {item.error}
                  </Typography>
                </Box>
              )}
              <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 1.5 }}>
                {facts.map(([label, value]) => (
                  <Box key={label}>
                    <Box component="dt" sx={secondarySx}>
                      {label}
                    </Box>
                    <Box component="dd" sx={{ m: 0, fontFamily: dataFont, fontSize: '0.82rem', color: tokens.ink, overflowWrap: 'anywhere' }}>
                      {value}
                    </Box>
                  </Box>
                ))}
              </Box>
              <Button size="small" variant="outlined" onClick={() => void copyDetails()} sx={{ mt: 2 }}>
                Copy details
              </Button>
            </Box>
          </Collapse>
        </TableCell>
      </TableRow>
    </>
  );
};

export default ActivityRow;
