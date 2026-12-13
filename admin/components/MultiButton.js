import { useEffect } from 'react';

// Persist the selected key, independent of the translated button text.
export default function MultiButton({ value, setValue, labels, options = labels, storageKey, label }) {
  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (options.includes(saved)) setValue(saved);
    } catch { /* Storage may be unavailable. */ }
    // Restore once per list, never on a language change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  function select(next) {
    setValue(next);
    if (!storageKey) return;
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Session only. */ }
  }

  return (
    <div className="ops-segments" role="group" aria-label={label}>
      {options.map((key, i) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => select(key)}>
          {labels[i]}
        </button>
      ))}
    </div>
  );
}
