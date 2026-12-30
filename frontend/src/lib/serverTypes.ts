export const SERVER_RANGES = [
  { value: '15m', label: '15 minutes', minutes: 15 },
  { value: '1h', label: '1 hour', minutes: 60 },
  { value: '24h', label: '24 hours', minutes: 1440 },
] as const;

export type ServerRange = typeof SERVER_RANGES[number]['value'];

export interface ServerPoint {
  sampled_at: number;
  cpu_percent: number | null;
  ram_used_bytes: number | null;
  users_online: number | null;
}

export interface ServerCore {
  core: number;
  cpu_percent: number | null;
  process_name: string | null;
  pid: number | null;
}

export interface ServerProcess {
  pid: number;
  name: string;
  cpu_percent: number | null;
  rss_bytes: number;
  main_core: number | null;
  runtime_seconds: number;
  owner: { user_id: string; run_id: string | null } | null;
}

export interface ServerSnapshot extends ServerPoint {
  ram_total_bytes: number | null;
  load_average: [number, number, number] | null;
  cores: ServerCore[];
  processes: ServerProcess[];
  disk?: { used_bytes: number; total_bytes: number; percent: number } | null;
  services?: { name: string; status: 'running' | 'stopped' | 'unknown'; uptime_seconds: number | null }[];
  unavailable: ('cpu' | 'ram' | 'load' | 'processes' | 'core_attribution' | 'users_online' | 'run_owners' | 'disk' | 'services')[];
}

export interface ServerHistory {
  bucket_seconds: number;
  points: ServerPoint[];
}
