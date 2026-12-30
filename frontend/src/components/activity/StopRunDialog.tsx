import React, { useState } from 'react';
import { Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import toast from 'react-hot-toast';
import { ActivityItem, AdminUser, getErrorMessage, stopRun } from '../../lib/api';
import { fullName } from '../../lib/users';

interface Props {
  item: ActivityItem;
  user?: AdminUser;
  onClose: () => void;
  onDone: () => void;
}

const StopRunDialog: React.FC<Props> = ({ item, user, onClose, onDone }) => {
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!item.stop) return;
    setSaving(true);
    try {
      const { status } = await stopRun(item.stop);
      toast.success(status === 'stopped' ? 'Run stopped' : 'Stop requested. The run ends shortly');
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not stop the run'));
    }
    // After an error too: the run may have ended meanwhile
    onDone();
    onClose();
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose}>
      <DialogTitle>Stop this run?</DialogTitle>
      <DialogContent>
        <DialogContentText>
          <strong>{item.choice ?? item.trigger}</strong> for {user ? fullName(user) : item.user_id} (
          {item.project_name ?? item.project_id ?? 'no project'}) will end without a result. The user can run it again.
        </DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={saving}>
          Keep running
        </Button>
        <Button onClick={() => void submit()} variant="contained" color="error" disabled={saving}>
          {saving ? <CircularProgress size={18} sx={{ color: '#fff' }} /> : 'Stop run'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default StopRunDialog;
