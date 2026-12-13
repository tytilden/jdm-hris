import { useEffect, useRef } from 'react';

interface StackEntry {
  id: symbol;
  onClose: () => void;
}

const escapeStack: StackEntry[] = [];
let listenerAttached = false;

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  const top = escapeStack[escapeStack.length - 1];
  if (!top) return;
  e.preventDefault();
  top.onClose();
}

function ensureGlobalListener() {
  if (!listenerAttached && typeof window !== 'undefined') {
    window.addEventListener('keydown', handleGlobalKeyDown);
    listenerAttached = true;
  }
}

function cleanupGlobalListener() {
  if (listenerAttached && escapeStack.length === 0 && typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeyDown);
    listenerAttached = false;
  }
}

/**
 * Registers an Escape-key close handler on a LIFO modal stack so pressing Escape
 * always closes only the topmost open popup window / modal.
 */
export function useEscapeKey(onClose: () => void, active = true): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const entry: StackEntry = {
      id: Symbol('escape-modal'),
      onClose: () => onCloseRef.current(),
    };
    escapeStack.push(entry);
    ensureGlobalListener();

    return () => {
      const idx = escapeStack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) {
        escapeStack.splice(idx, 1);
      }
      cleanupGlobalListener();
    };
  }, [active]);
}
