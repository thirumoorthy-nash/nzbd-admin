import type { ActivityItem, ActivityPhase, ActivityStatus } from '../../lib/api';
import type { Tone } from '../../theme';

export const STATUS: Record<ActivityStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'warn' },
  running: { label: 'Running', tone: 'info' },
  completed: { label: 'Completed', tone: 'ok' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  replaced: { label: 'Replaced', tone: 'neutral' },
  other: { label: 'Unknown', tone: 'neutral' },
};

/** Each attempt keeps its own record, so a retry that worked is shown on the failed one. */
export const statusOf = (item: ActivityItem): { label: string; tone: Tone } =>
  item.status === 'failed' && item.later_run_id ? { label: 'Failed, later run succeeded', tone: 'warn' } : STATUS[item.status];

export const PHASE: Record<ActivityPhase, string> = {
  context: 'Context',
  massing: 'Massing',
  passive: 'Passive',
  active: 'Active',
  other: 'General',
};

const SILENT_MS = 30 * 60_000;

export const isActive = (item: ActivityItem) => item.status === 'queued' || item.status === 'running';

/** An unfinished run that has not reported for 30 minutes has probably stopped. */
export const isSilent = (item: ActivityItem, now: number) => {
  const last = item.updated_at ?? item.started_at;
  return isActive(item) && Boolean(last) && now - new Date(last as string).getTime() > SILENT_MS;
};

export const formatDuration = (item: ActivityItem, now: number) => {
  if (!item.started_at || (!item.finished_at && !isActive(item))) return '—';
  const end = item.finished_at ? new Date(item.finished_at).getTime() : now;
  const ms = Math.max(0, end - new Date(item.started_at).getTime());
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
};
