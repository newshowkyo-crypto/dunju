import { useEffect, useRef } from 'react';

export default function useDialog(open) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open || !ref.current) return undefined;
    const dialog = ref.current;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      previous?.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}
