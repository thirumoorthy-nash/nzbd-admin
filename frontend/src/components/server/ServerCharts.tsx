import { Box, Typography } from '@mui/material';
import { LineChart } from '@mui/x-charts/LineChart';
import type { ServerPoint } from '../../lib/serverTypes';
import { cardSx, tokens } from '../../theme';

export const GIB = 1024 ** 3;

const charts = [
  { title: 'CPU usage', key: 'cpu_percent', color: '#5343ce', unit: '%' },
  { title: 'RAM used', key: 'ram_used_bytes', color: '#19735c', unit: ' GiB' },
  { title: 'Users online', key: 'users_online', color: '#285e9c', unit: '' },
] as const;

export function ServerCharts({ points, start, end }: {
  points: ServerPoint[];
  start: number;
  end: number;
}) {
  const dates = points.map(({ sampled_at }) => new Date(sampled_at));
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'repeat(3, minmax(0, 1fr))' }, gap: 2 }}>
      {charts.map(({ title, key, color, unit }) => {
        const values = points.map((point) => {
          const value = point[key];
          return key === 'ram_used_bytes' && value !== null ? value / GIB : value;
        });
        return (
          <Box key={key} component="section" aria-label={title} sx={{ ...cardSx, minWidth: 0, p: 2 }}>
            <Typography component="h3" fontWeight={700}>{title}</Typography>
            {values.every((value) => value === null) ? (
              <Box sx={{ display: 'grid', placeItems: 'center', height: 190, color: tokens.inkMuted }}>
                No samples in this range
              </Box>
            ) : (
              <LineChart
                height={190}
                skipAnimation
                margin={{ top: 16, right: 16, bottom: 8, left: 4 }}
                xAxis={[{ scaleType: 'time', data: dates, min: new Date(start), max: new Date(end) }]}
                yAxis={[{ min: 0, max: key === 'cpu_percent' ? 100 : undefined, width: 44, tickNumber: 4 }]}
                series={[{
                  label: title, data: values, color, curve: 'linear', showMark: values.filter((value) => value !== null).length < 2,
                  connectNulls: false,
                  valueFormatter: (value) => value === null ? 'Unavailable' : `${Number(value.toFixed(1))}${unit}`,
                }]}
                grid={{ horizontal: true }}
                hideLegend
              />
            )}
          </Box>
        );
      })}
    </Box>
  );
}
