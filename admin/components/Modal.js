import { useId } from 'react';
import { Dialog } from '@mui/material';

export default function Modal({ open, onClose, title, children, footer, width = 600 }) {
  const titleId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={title != null ? titleId : undefined}
      maxWidth={false}
      PaperProps={{
        className: 'ops-modal',
        sx: { m: 2, width, maxWidth: 'calc(100% - 32px)', maxHeight: 'calc(100dvh - 32px)', borderRadius: 3 },
      }}
    >
      {title != null && (
        <div className="model-header">
          <p id={titleId} className="m-0">{title}</p>
        </div>
      )}
      <div className="model-body">{children}</div>
      {footer != null && <div className="model-footer">{footer}</div>}
    </Dialog>
  );
}
