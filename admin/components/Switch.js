import SwitchMui from '@mui/material/Switch';

// 原版开关：label.switch.me-2 > MuiSwitch
export default function Switch({ value, onChange, onClick, disabled }) {
  return (
    <label className="switch me-2">
      <SwitchMui
        checked={!!value}
        onChange={onChange}
        inputProps={{ 'aria-label': 'controlled' }}
        onClick={onClick}
        style={{ cursor: 'pointer', color: '#fff' }}
        disabled={disabled}
      />
    </label>
  );
}
