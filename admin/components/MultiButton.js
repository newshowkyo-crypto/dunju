import { useEffect } from 'react';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';

// 原版 multiButton：MUI ToggleButtonGroup，值持久化到 localStorage.multiButton
export default function MultiButton({ value, setValue, labels = [], storageKey = 'multiButton' }) {
  useEffect(() => {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      try {
        setValue(JSON.parse(saved));
        return;
      } catch (e) {
        /* ignore */
      }
    }
    setValue(labels[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handle = (e, v) => {
    if (v == null) return;
    setValue(v);
    if (v === 'Fake User' || v === 'User' || v === 'Profile' || v === 'Avatar' || v === '') return;
    localStorage.setItem(storageKey, JSON.stringify(v || labels[0]));
  };

  return (
    <div className="multiButton">
      {labels.map((label, i) => (
        <ToggleButtonGroup key={label} value={value} exclusive onChange={handle} aria-label="text alignment">
          <ToggleButton value={label} aria-label={label}>
            <span className="text-capitalize">{label}</span>
          </ToggleButton>
        </ToggleButtonGroup>
      ))}
    </div>
  );
}
