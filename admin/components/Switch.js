import SwitchMui from '@mui/material/Switch';

// 原版开关：label.switch.me-2 > MuiSwitch
export default function Switch({ value, onChange, onClick, disabled, label }) {
  return (
    <label className="switch me-2">
      <SwitchMui
        checked={!!value}
        onChange={onChange}
        inputProps={{ 'aria-label': label }}
        onClick={onClick}
        sx={{
          '& .MuiSwitch-switchBase.Mui-checked': { color: '#5543b9' },
          '& .MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': { backgroundColor: '#5543b9' },
          '& .Mui-focusVisible .MuiSwitch-thumb': { outline: '3px solid #8d7eff' },
        }}
        disabled={disabled}
      />
    </label>
  );
}
