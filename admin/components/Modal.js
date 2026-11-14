import { Dialog, Box } from '@mui/material';

// 原版模态框：MUI Dialog + Box（居中，宽 600，圆角 5，边框 #C9C9C9）
const SX = {
  position: 'absolute',
  top: '50%',
  left: '50%',
  transform: 'translate(-50%, -50%)',
  width: 600,
  backgroundColor: 'background.paper',
  borderRadius: '5px',
  border: '1px solid #C9C9C9',
  boxShadow: '24px',
};

export default function Modal({ open, onClose, title, children, footer, width }) {
  return (
    <div>
      <Dialog
        open={open}
        onClose={onClose}
        aria-labelledby="modal-modal-title"
        aria-describedby="modal-modal-description"
      >
        <Box sx={width ? { ...SX, width } : SX} className="">
          {title != null && (
            <div className="model-header">
              <p className="m-0">{title}</p>
            </div>
          )}
          <div className="model-body">{children}</div>
          {footer != null && <div className="model-footer">{footer}</div>}
        </Box>
      </Dialog>
    </div>
  );
}
