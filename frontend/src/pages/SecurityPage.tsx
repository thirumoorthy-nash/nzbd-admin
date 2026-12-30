import React, { useState } from 'react';
import { Alert, Box, Button, TextField, Typography } from '@mui/material';
import toast from 'react-hot-toast';
import PageLayout from '../components/ui/PageLayout';
import { ToneChip } from '../components/ui/controls';
import { disableMfa, enableMfa, getErrorMessage, refreshAdmin, startMfaSetup } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { useAdmin } from '../lib/useAdmin';
import { cardSx, dataFont, tokens } from '../theme';

const formSx = { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, maxWidth: 420 };

const SecurityPage: React.FC = () => {
  const { admin } = useAdmin();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = Boolean(admin?.mfa_enabled);

  const run = (action: () => Promise<void>) => async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(getErrorMessage(err, 'That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const start = run(async () => {
    setSetup(await startMfaSetup(password));
    setPassword('');
  });
  const finish = run(async () => {
    setRecovery(await enableMfa(code.trim()));
    setSetup(null);
    setCode('');
    await refreshAdmin().catch(() => undefined);
  });
  const turnOff = run(async () => {
    await disableMfa(password, code.trim());
    setPassword('');
    setCode('');
    setTurningOff(false);
    toast.success('Two-factor sign-in is off');
    await refreshAdmin().catch(() => undefined);
  });

  const copyCodes = () =>
    copyText((recovery ?? []).join('\n')).then(() => toast.success('Codes copied'), () => toast.error('Could not copy the codes'));

  const passwordField = (
    <TextField label="Your password" type="password" autoComplete="current-password" fullWidth value={password} onChange={(e) => setPassword(e.target.value)} />
  );
  const codeField = (label: string) => (
    <TextField label={label} autoComplete="one-time-code" fullWidth value={code} onChange={(e) => setCode(e.target.value)} slotProps={{ htmlInput: { maxLength: 40 } }} />
  );

  return (
    <PageLayout title="Security" description="Protect your admin account with a second step at sign-in.">
      {admin?.mfa_required && <Alert severity="warning">Set up two-factor sign-in to use the rest of the portal.</Alert>}
      <Box component="section" sx={{ ...cardSx, p: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <Typography component="h2" sx={{ fontWeight: 700, color: tokens.ink }}>Two-factor sign-in</Typography>
          <ToneChip tone={enabled ? 'ok' : 'warn'} label={enabled ? 'On' : 'Off'} />
        </Box>
        {error && <Alert severity="error">{error}</Alert>}

        {recovery ? (
          <Box sx={{ ...formSx, maxWidth: 560 }}>
            <Alert severity="warning">Save these recovery codes now. They are not shown again. Each one signs you in once if you lose your phone.</Alert>
            <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, columnGap: 4, rowGap: 0.5, fontFamily: dataFont, color: tokens.ink }}>
              {recovery.map((value) => <li key={value}>{value}</li>)}
            </Box>
            <Box sx={{ display: 'flex', gap: 1.5 }}>
              <Button variant="outlined" onClick={() => void copyCodes()}>Copy codes</Button>
              <Button variant="contained" onClick={() => setRecovery(null)}>I saved them</Button>
            </Box>
          </Box>
        ) : setup ? (
          <Box component="form" onSubmit={finish} sx={formSx}>
            <Typography sx={{ color: tokens.ink }}>Scan this with an authenticator app, then enter the 6-digit code it shows.</Typography>
            <Box component="img" src={setup.qr} alt="QR code for your authenticator app" sx={{ width: 220, height: 220, bgcolor: '#fff' }} />
            <Typography sx={{ color: tokens.inkMuted, fontSize: '0.85rem' }}>
              Cannot scan it? Enter this key: <Box component="span" sx={{ fontFamily: dataFont, color: tokens.ink, overflowWrap: 'anywhere' }}>{setup.secret}</Box>
            </Typography>
            {codeField('6-digit code')}
            <Button type="submit" variant="contained" disabled={busy || code.trim().length < 6}>Turn on</Button>
          </Box>
        ) : enabled ? (
          turningOff ? (
            <Box component="form" onSubmit={turnOff} sx={formSx}>
              {passwordField}
              {codeField('Code from your app, or a recovery code')}
              <Box sx={{ display: 'flex', gap: 1.5 }}>
                <Button onClick={() => setTurningOff(false)}>Cancel</Button>
                <Button type="submit" color="error" variant="contained" disabled={busy || !password || code.trim().length < 6}>Turn off</Button>
              </Box>
            </Box>
          ) : (
            <Box sx={formSx}>
              <Typography sx={{ color: tokens.ink }}>You enter a code from your authenticator app each time you sign in.</Typography>
              <Button color="error" variant="outlined" onClick={() => setTurningOff(true)}>Turn off two-factor sign-in</Button>
            </Box>
          )
        ) : (
          <Box component="form" onSubmit={start} sx={formSx}>
            <Typography sx={{ color: tokens.ink }}>Confirm your password to start.</Typography>
            {passwordField}
            <Button type="submit" variant="contained" disabled={busy || !password}>Set up two-factor sign-in</Button>
          </Box>
        )}
      </Box>
    </PageLayout>
  );
};

export default SecurityPage;
