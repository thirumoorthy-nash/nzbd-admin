import React, { useState } from 'react';
import { FormControlLabel, Switch } from '@mui/material';
import SupportList, { STATES } from '../components/support/SupportList';
import { FilterToggle, RefreshButton, SearchField, Toolbar } from '../components/ui/controls';
import PageLayout from '../components/ui/PageLayout';
import type { SupportPage as Page, SupportState } from '../lib/api';
import { useDebounced } from '../lib/useDebounced';

const SupportPage: React.FC = () => {
  const [state, setState] = useState<SupportState | 'all'>('open');
  const [undelivered, setUndelivered] = useState(false);
  const [search, setSearch] = useState('');
  const [counts, setCounts] = useState<Page['counts'] | null>(null);
  const [revision, setRevision] = useState(0);
  const q = useDebounced(search.trim());

  return (
    <PageLayout
      title="Support"
      description="Messages users sent from Help & FAQ."
      actions={<RefreshButton busy={false} onClick={() => setRevision((value) => value + 1)} />}
    >
      <Toolbar>
        <SearchField label="Search messages" placeholder="Reference, email, subject or text" value={search} onChange={setSearch} />
        <FilterToggle
          label="Status"
          value={state}
          onChange={setState}
          options={[
            ...STATES.map((s) => ({ value: s.value, label: counts ? `${s.label} (${counts[s.value]})` : s.label })),
            { value: 'all' as const, label: 'All' },
          ]}
        />
        <FormControlLabel
          control={<Switch checked={undelivered} onChange={(e) => setUndelivered(e.target.checked)} />}
          label="Only messages whose email failed"
        />
      </Toolbar>
      <SupportList filters={{ state: state === 'all' ? undefined : state, undelivered, q }} revision={revision} onCounts={setCounts} />
    </PageLayout>
  );
};

export default SupportPage;
