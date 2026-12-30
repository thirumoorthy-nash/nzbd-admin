import React from 'react';
import { Alert, AppBar, Box, Button, Snackbar, Toolbar, Typography } from '@mui/material';
import { Logout as LogoutIcon } from '@mui/icons-material';
import { NavLink, useNavigate } from 'react-router-dom';
import nashMainLogo from '../assets/images/LOGO2.svg';
import { getErrorMessage, logout } from '../lib/api';
import { useAdmin } from '../lib/useAdmin';
import { tokens, toneSx } from '../theme';

const NAV = [
  { to: '/users', label: 'Users', permission: 'users.read' },
  { to: '/support', label: 'Support', permission: 'support.read' },
  { to: '/activity', label: 'Activity', permission: 'activity.read' },
  { to: '/invoices', label: 'Invoices', permission: 'invoices.read' },
  { to: '/server', label: 'Server', permission: 'server.read' },
  { to: '/notice', label: 'Notice', permission: 'announcements.write' },
  { to: '/team', label: 'Team', permission: 'team.manage' },
  { to: '/audit', label: 'Audit log', permission: 'audit.read' },
  { to: '/security', label: 'Security' },
];

const getInitials = (value: string) => {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : value.slice(0, 2)).toUpperCase();
};

const AdminHeader: React.FC = () => {
  const navigate = useNavigate();
  const { admin, can } = useAdmin();
  const name = admin?.username || 'Admin';

  const [signingOut, setSigningOut] = React.useState(false);
  const [logoutError, setLogoutError] = React.useState('');

  const handleLogout = async () => {
    setSigningOut(true);
    setLogoutError('');
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (error) {
      setLogoutError(getErrorMessage(error, 'Sign-out failed. Try again.'));
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <AppBar
      position="fixed"
      elevation={0}
      sx={{ bgcolor: tokens.surface, borderBottom: `1px solid ${tokens.line}`, height: 'var(--header-height)' }}
    >
      <Toolbar
        sx={{
          minHeight: 'var(--header-height) !important',
          px: { xs: 2, md: 4 },
          columnGap: 2,
          flexWrap: { xs: 'wrap', sm: 'nowrap' },
          alignContent: 'center',
        }}
      >
        <Box component="img" src={nashMainLogo} alt="NashZero" sx={{ height: 42 }} />
        <Typography
          sx={{ ...toneSx.info, fontWeight: 700, fontSize: '0.8rem', px: 1.25, py: 0.5, borderRadius: tokens.radiusSm }}
        >
          Admin
        </Typography>
        <Box component="nav" aria-label="Admin pages" sx={{ display: 'flex', gap: 0.5, order: { xs: 1, sm: 0 }, width: { xs: '100%', sm: 'auto' }, overflowX: 'auto', minWidth: 0 }}>
          {NAV.filter((item) => !item.permission || (!admin?.mfa_required && can(item.permission))).map((item) => (
            <Button
              key={item.to}
              component={NavLink}
              to={item.to}
              sx={{ px: { xs: 1, lg: 1.5 }, minWidth: { xs: 0, sm: 64 }, flexShrink: 0, whiteSpace: 'nowrap', '&.active': { color: tokens.ink, bgcolor: tokens.accentSoft } }}
            >
              {item.label}
            </Button>
          ))}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, ml: 'auto' }}>
          <Box
            aria-hidden="true"
            sx={{
              ...toneSx.info,
              width: 36,
              height: 36,
              borderRadius: '50%',
              display: { xs: 'none', md: 'flex' },
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
              fontWeight: 700,
            }}
          >
            {getInitials(name)}
          </Box>
          <Typography sx={{ color: tokens.ink, fontSize: '0.9rem', display: { xs: 'none', xl: 'block' } }}>{name}</Typography>
          <Button disabled={signingOut} onClick={handleLogout} startIcon={<LogoutIcon fontSize="small" />} sx={{ color: tokens.danger }}>
            {signingOut ? 'Signing out…' : 'Sign out'}
          </Button>
        </Box>
      </Toolbar>
      <Snackbar open={Boolean(logoutError)} autoHideDuration={6000} onClose={() => setLogoutError('')}>
        <Alert severity="error" onClose={() => setLogoutError('')}>{logoutError}</Alert>
      </Snackbar>
    </AppBar>
  );
};

export default AdminHeader;
