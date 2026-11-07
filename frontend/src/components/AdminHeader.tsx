import React from 'react';
import { AppBar, Box, Button, Toolbar, Typography } from '@mui/material';
import { Logout as LogoutIcon } from '@mui/icons-material';
import { NavLink, useNavigate } from 'react-router-dom';
import nashMainLogo from '../assets/images/LOGO2.svg';
import { session } from '../lib/api';

const getInitials = (value: string) => {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : value.slice(0, 2)).toUpperCase();
};

const AdminHeader: React.FC = () => {
  const navigate = useNavigate();
  const admin = session.getAdmin();
  const name = admin?.username || 'Admin';

  const handleLogout = () => {
    session.clear();
    navigate('/login', { replace: true });
  };

  return (
    <AppBar
      position="fixed"
      elevation={0}
      sx={{ bgcolor: '#fff', borderBottom: '1px solid #e0e0e0', boxShadow: 'none' }}
    >
      <Toolbar sx={{ minHeight: 'calc(var(--header-height) - 1rem) !important', gap: 2 }}>
        <Box component="img" src={nashMainLogo} alt="NashZero" sx={{ height: 42 }} />
        <Typography
          sx={{
            color: '#4d99cc',
            fontWeight: 600,
            fontSize: '0.8rem',
            textTransform: 'uppercase',
            letterSpacing: '0.06em',
            px: 1.25,
            py: 0.5,
            borderRadius: 10,
            border: '1px solid rgba(77,153,204,0.38)',
            bgcolor: 'rgba(232, 246, 255, 0.9)',
          }}
        >
          Admin
        </Typography>
        <Box component="nav" sx={{ display: 'flex', gap: 0.5, ml: 2 }}>
          {[
            { to: '/users', label: 'Users' },
            { to: '/invoices', label: 'Invoices' },
          ].map((item) => (
            <Button
              key={item.to}
              component={NavLink}
              to={item.to}
              sx={{
                color: '#666',
                textTransform: 'none',
                fontWeight: 600,
                borderRadius: 10,
                px: 2,
                '&.active': { color: '#4d99cc', bgcolor: 'rgba(232, 246, 255, 0.95)' },
              }}
            >
              {item.label}
            </Button>
          ))}
        </Box>
        <Box sx={{ flex: 1 }} />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <Box
            aria-hidden="true"
            sx={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#0f172a',
              fontSize: 12,
              fontWeight: 800,
              background: 'linear-gradient(135deg, rgba(255,255,255,0.95), rgba(218,238,252,0.8))',
              border: '1px solid rgba(77,153,204,0.38)',
              boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(255,255,255,0.9)',
            }}
          >
            {getInitials(name)}
          </Box>
          <Typography
            sx={{ color: '#1a1a1a', fontSize: '0.9rem', display: { xs: 'none', sm: 'block' } }}
          >
            {name}
          </Typography>
          <Button
            onClick={handleLogout}
            startIcon={<LogoutIcon fontSize="small" />}
            sx={{ color: '#4d99cc', textTransform: 'none', fontWeight: 600, ml: 1 }}
          >
            Sign out
          </Button>
        </Box>
      </Toolbar>
    </AppBar>
  );
};

export default AdminHeader;
