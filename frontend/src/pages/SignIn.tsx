import React, { useState } from 'react';
import axios from 'axios';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  TextField,
  Typography,
} from '@mui/material';
import { Lock, Person, Visibility, VisibilityOff } from '@mui/icons-material';
import { Navigate, useNavigate } from 'react-router-dom';
import logo from '../assets/images/LOGO2.svg';
import { getErrorMessage, login, session, verifyMfa } from '../lib/api';
import { cardSx, tokens } from '../theme';

const SignIn: React.FC = () => {
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');

  if (session.getToken()) return <Navigate to="/users" replace />;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const result = challenge ? await verifyMfa(challenge, code.trim()) : await login(username.trim(), password);
      if (result.mfa_challenge) setChallenge(result.mfa_challenge);
      else navigate(result.admin?.mfa_required ? '/security' : '/users', { replace: true });
    } catch (err) {
      if (challenge && axios.isAxiosError(err) && err.response?.status === 401) {
        setChallenge(null);
        setCode('');
        setError('The sign-in took too long. Enter your password again.');
      } else setError(getErrorMessage(err, 'Sign in failed. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        px: 2,
      }}
    >
      <Box component="main" sx={{ ...cardSx, width: '100%', maxWidth: 440 }}>
        <Box sx={{ p: 3 }}>
          <Box component="img" src={logo} alt="NashZero" sx={{ height: 42, mb: 2 }} />
          <Typography component="h1" sx={{ fontWeight: 700, color: tokens.ink, fontSize: '1.5rem' }}>
            {challenge ? 'Two-factor code' : 'Admin sign in'}
          </Typography>
          <Typography sx={{ color: tokens.inkMuted, fontSize: '0.95rem' }}>
            {challenge
              ? 'Enter the 6-digit code from your authenticator app, or a recovery code.'
              : 'Only accounts with admin access can sign in.'}
          </Typography>
        </Box>

        <Box sx={{ px: 3, pb: 3 }}>
          <Box
            component="form"
            onSubmit={handleSubmit}
            sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}
          >
            {error && (
              <Alert severity="error">
                {error}
              </Alert>
            )}
            {challenge ? (
              <TextField
                key="code"
                label="Code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                InputLabelProps={{ required: false }}
                autoFocus
                autoComplete="one-time-code"
                slotProps={{ htmlInput: { maxLength: 40 } }}
              />
            ) : (<>
            <TextField
              label="Username or email"
              variant="outlined"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              InputLabelProps={{ required: false }}
              autoFocus
              autoComplete="username"
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <Person sx={{ color: tokens.inkSubtle }} />
                  </InputAdornment>
                ),
              }}
            />
            <TextField
              label="Password"
              type={showPassword ? 'text' : 'password'}
              variant="outlined"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              InputLabelProps={{ required: false }}
              autoComplete="current-password"
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <Lock sx={{ color: tokens.inkSubtle }} />
                  </InputAdornment>
                ),
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton
                      onClick={() => setShowPassword((v) => !v)}
                      edge="end"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      sx={{ color: tokens.inkSubtle }}
                    >
                      {showPassword ? <VisibilityOff /> : <Visibility />}
                    </IconButton>
                  </InputAdornment>
                ),
              }}
            />
            </>)}
            <Button type="submit" variant="contained" disabled={loading} sx={{ py: 1.25 }}>
              {loading ? <CircularProgress size={24} sx={{ color: '#fff' }} /> : 'Sign in'}
            </Button>
          </Box>
        </Box>
      </Box>
    </Box>
  );
};

export default SignIn;
