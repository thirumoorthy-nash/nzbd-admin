import { createTheme } from '@mui/material/styles';

/** Admin design tokens. Same values as nzbd-frontend's src/features/account/theme.ts. */
export const tokens = {
  ink: '#0f172a',
  inkMuted: 'rgba(15,23,42,0.64)',
  inkSubtle: 'rgba(15,23,42,0.5)',
  accent: '#4d99cc',
  accentHover: '#4490c4',
  accentSoft: 'rgba(77,153,204,0.12)',
  line: 'rgba(77,153,204,0.18)',
  lineSubtle: 'rgba(15,23,42,0.08)',
  surface: '#ffffff',
  surfaceSoft: '#f8fafc',
  ok: '#157a46',
  okSoft: 'rgba(21,122,70,0.12)',
  warn: '#9a5b00',
  warnSoft: 'rgba(214,140,0,0.14)',
  danger: '#b42318',
  dangerSoft: 'rgba(180,35,24,0.1)',
  neutralSoft: 'rgba(15,23,42,0.06)',
  buttonDark: '#1f2937',
  buttonDarkHover: '#111827',
  page: '#f5f8fb',
  cardShadow: '0 12px 32px rgba(15,23,42,0.05)',
  radiusSm: '12px',
  radiusMd: '14px',
  radiusLg: '18px',
} as const;

export const fontStack =
  '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
export const dataFont = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

export type Tone = 'ok' | 'info' | 'warn' | 'danger' | 'neutral';

export const toneSx: Record<Tone, { color: string; bgcolor: string }> = {
  ok: { color: tokens.ok, bgcolor: tokens.okSoft },
  info: { color: '#2f6f9b', bgcolor: tokens.accentSoft },
  warn: { color: tokens.warn, bgcolor: tokens.warnSoft },
  danger: { color: tokens.danger, bgcolor: tokens.dangerSoft },
  neutral: { color: tokens.inkMuted, bgcolor: tokens.neutralSoft },
};

export const cardSx = {
  bgcolor: tokens.surface,
  border: `1px solid ${tokens.line}`,
  borderRadius: tokens.radiusLg,
  boxShadow: tokens.cardShadow,
} as const;

// Component looks live here, so pages only describe layout
export const theme = createTheme({
  palette: {
    primary: { main: tokens.accent, dark: tokens.accentHover, contrastText: '#ffffff' },
    error: { main: tokens.danger },
    warning: { main: tokens.warn },
    success: { main: tokens.ok },
    text: { primary: tokens.ink, secondary: tokens.inkMuted, disabled: tokens.inkSubtle },
    background: { default: tokens.page, paper: tokens.surface },
    divider: tokens.lineSubtle,
  },
  shape: { borderRadius: 12 },
  typography: { fontFamily: fontStack },
  transitions: { duration: { shortest: 100, shorter: 120, short: 140 } },
  components: {
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { textTransform: 'none', fontWeight: 700, borderRadius: tokens.radiusSm, minHeight: 40 },
        sizeSmall: { minHeight: 32 },
        containedPrimary: {
          backgroundColor: tokens.buttonDark,
          '&:hover': { backgroundColor: tokens.buttonDarkHover },
        },
        outlinedPrimary: {
          color: tokens.ink,
          borderColor: tokens.line,
          '&:hover': { borderColor: tokens.accent, backgroundColor: tokens.accentSoft },
        },
        textPrimary: { color: tokens.inkMuted, '&:hover': { backgroundColor: tokens.neutralSoft } },
      },
    },
    MuiDialog: { styleOverrides: { paper: { borderRadius: tokens.radiusLg, padding: 8 } } },
    MuiDialogTitle: { styleOverrides: { root: { color: tokens.ink, fontWeight: 700 } } },
    MuiAlert: { styleOverrides: { root: { borderRadius: tokens.radiusSm } } },
    MuiChip: { styleOverrides: { root: { fontWeight: 600, fontSize: '0.75rem' } } },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: tokens.lineSubtle, fontSize: '0.9rem', color: tokens.inkMuted, padding: '14px 16px' },
        head: {
          color: tokens.inkMuted,
          fontWeight: 600,
          fontSize: '0.8rem',
          whiteSpace: 'nowrap',
          backgroundColor: tokens.surfaceSoft,
        },
      },
    },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          textTransform: 'none',
          fontWeight: 600,
          padding: '7px 14px',
          color: tokens.inkMuted,
          borderColor: tokens.line,
          '&.Mui-selected': { color: tokens.ink, backgroundColor: tokens.accentSoft },
          '&.Mui-selected:hover': { backgroundColor: 'rgba(77,153,204,0.2)' },
        },
      },
    },
    // Labels sit above the field and are always visible
    MuiInputLabel: {
      defaultProps: { shrink: true },
      styleOverrides: {
        root: {
          position: 'static',
          transform: 'none',
          marginBottom: 6,
          fontSize: '0.8rem',
          fontWeight: 600,
          color: tokens.ink,
          whiteSpace: 'normal',
          '&.Mui-focused': { color: tokens.ink },
        },
      },
    },
    MuiAutocomplete: { styleOverrides: { inputRoot: { paddingTop: 1, paddingBottom: 1 } } },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          borderRadius: tokens.radiusSm,
          backgroundColor: tokens.surface,
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: tokens.accent },
        },
        input: { padding: '10px 12px' },
        notchedOutline: { top: 0, borderColor: tokens.line, '& legend': { display: 'none' } },
      },
    },
  },
});
