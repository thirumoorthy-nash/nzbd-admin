import React from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  InputAdornment,
  TableCell,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import { Refresh as RefreshIcon, Search as SearchIcon } from '@mui/icons-material';
import { cardSx, tokens, Tone, toneSx } from '../../theme';

export const Toolbar: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box sx={{ ...cardSx, p: 2, display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 2 }}>{children}</Box>
);

export const SearchField: React.FC<{ label: string; placeholder: string; value: string; onChange: (value: string) => void }> = ({
  label,
  placeholder,
  value,
  onChange,
}) => (
  <TextField
    label={label}
    placeholder={placeholder}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    sx={{ flex: '1 1 260px' }}
    InputProps={{
      startAdornment: (
        <InputAdornment position="start">
          <SearchIcon fontSize="small" sx={{ color: tokens.inkSubtle }} />
        </InputAdornment>
      ),
    }}
  />
);

interface FilterProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}

export function FilterToggle<T extends string>({ label, value, options, onChange }: FilterProps<T>) {
  return (
    <Box sx={{ maxWidth: '100%' }}>
      <Box component="span" sx={{ display: 'block', mb: 0.75, fontSize: '0.8rem', fontWeight: 600, color: tokens.ink }}>
        {label}
      </Box>
      <ToggleButtonGroup
        exclusive
        size="small"
        aria-label={label}
        value={value}
        onChange={(_, next: T | null) => next && onChange(next)}
        sx={{ flexWrap: 'wrap' }}
      >
        {options.map((option) => (
          <ToggleButton key={option.value} value={option.value}>
            {option.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}

export const RefreshButton: React.FC<{ busy: boolean; onClick: () => void }> = ({ busy, onClick }) => (
  <Button
    variant="outlined"
    onClick={onClick}
    disabled={busy}
    startIcon={busy ? <CircularProgress size={16} /> : <RefreshIcon fontSize="small" />}
    sx={{ bgcolor: tokens.surface }}
  >
    Refresh
  </Button>
);

export const ToneChip = React.forwardRef<HTMLDivElement, { tone: Tone; label: string }>(({ tone, label, ...rest }, ref) => (
  <Chip ref={ref} size="small" label={label} sx={toneSx[tone]} {...rest} />
));
ToneChip.displayName = 'ToneChip';

/** One full-width table row for the loading and empty states. */
export const TableMessage: React.FC<{ columns: number; loading?: boolean; children?: React.ReactNode }> = ({
  columns,
  loading,
  children,
}) => (
  <TableRow>
    <TableCell colSpan={columns} align="center" sx={{ py: 6 }}>
      {loading ? <CircularProgress size={28} aria-label="Loading" /> : children}
    </TableCell>
  </TableRow>
);
