import React from 'react';
import { Box, Typography } from '@mui/material';
import { tokens } from '../../theme';

interface Props {
  title: string;
  description: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

/** Page heading, actions and content under the fixed header; the page itself scrolls. */
const PageLayout: React.FC<Props> = ({ title, description, actions, children }) => (
  <Box
    component="main"
    sx={{
      pt: 'calc(var(--header-height) + 24px)',
      pb: 5,
      px: { xs: 2, md: 4 },
      maxWidth: 1480,
      mx: 'auto',
      display: 'flex',
      flexDirection: 'column',
      gap: 2.5,
    }}
  >
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
      <Box>
        <Typography component="h1" sx={{ fontSize: { xs: '1.5rem', md: '1.75rem' }, fontWeight: 700, color: tokens.ink }}>
          {title}
        </Typography>
        <Typography sx={{ fontSize: '0.95rem', color: tokens.inkMuted }}>{description}</Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>{actions}</Box>
    </Box>
    {children}
  </Box>
);

export default PageLayout;
