import { useCallback, useEffect, useRef, useState } from 'react';
import { readTicketDraftRecord, writeTicketDraft, deleteTicketDraft, isValidTicketDraft } from '@/lib/ticketDraft';
import { registerUnsavedWork } from '@/registerSW';
import type { StoredTicketDraft } from '@/lib/ticketDraft';

interface DraftOptions {
  /** Redigering: ett utkast sparat före denna tidpunkt (ms) är äldre än serverns version och kastas. */
  staleBefore?: number | null;
  /** Vänta med att avgöra utkastet tills serverns version är känd. */
  hold?: boolean;
}

export function useTicketDraft<T>(key: string, value: T, dirty: boolean, restore: (value: T) => void, options: DraftOptions = {}) {
  const { staleBefore = null, hold = false } = options;
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [loaded, setLoaded] = useState<{ draft: StoredTicketDraft<T> | null } | null>(null);
  const restoreRef = useRef(restore); restoreRef.current = restore;
  const latest = useRef(value); latest.current = value;
  const cleared = useRef(false);
  const hadContent = useRef(false);
  const queue = useRef(Promise.resolve<unknown>(undefined));
  useEffect(() => {
    let active = true;
    cleared.current = false;
    readTicketDraftRecord<T>(key).then(draft => { if (active) setLoaded({ draft }); })
      .catch(() => { if (active) { setStorageError(true); setLoaded({ draft: null }); } });
    return () => { active = false; };
  }, [key]);
  // Avgörandet tas först när (vid redigering) serverns version är laddad, så att ett
  // utkast som en kollega redan gjort inaktuellt aldrig skriver över serverns värden.
  useEffect(() => {
    if (!loaded || hold) return;
    const { draft } = loaded;
    setLoaded(null);
    if (draft) {
      if (!isValidTicketDraft(draft.value)) setRestoreError(true);
      else if (staleBefore != null && (draft.savedAt == null || draft.savedAt < staleBefore)) {
        void deleteTicketDraft(key).catch(() => setStorageError(true));
      } else {
        hadContent.current = true; restoreRef.current(draft.value); setRestored(true);
      }
    }
    setReady(true);
  }, [loaded, hold, staleBefore, key]);
  const save = useCallback(() => {
    if (cleared.current) return;
    const snapshot = latest.current;
    queue.current = queue.current.then(() => writeTicketDraft(key, snapshot)).catch(() => setStorageError(true));
  }, [key]);
  useEffect(() => {
    if (!ready) return;
    if (dirty) hadContent.current = true;
    if (!hadContent.current) return;
    // Immediate queued snapshots: a file picker/background transition must not beat a debounce.
    save();
  }, [ready, dirty, value, save]);
  useEffect(() => {
    if (!ready || !dirty) return;
    const release = registerUnsavedWork();
    const beforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; save(); };
    const hidden = () => { if (document.visibilityState === 'hidden') save(); };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('visibilitychange', hidden);
    return () => { release(); window.removeEventListener('beforeunload', beforeUnload); document.removeEventListener('visibilitychange', hidden); };
  }, [ready, dirty, save]);
  const clear = useCallback(async () => {
    cleared.current = true;
    await queue.current;
    await deleteTicketDraft(key).catch(() => setStorageError(true));
  }, [key]);
  const resume = useCallback(() => { cleared.current = false; }, []);
  /**
   * Släng ett återställt utkast: radera det och sluta spara tills formuläret har
   * återställts (dirty blir false) — annars skulle det halvt återställda formuläret
   * hinna skrivas tillbaka som ett nytt utkast.
   */
  const discarding = useRef(false);
  const discard = useCallback(async () => {
    cleared.current = true;
    discarding.current = true;
    hadContent.current = false;
    setRestored(false);
    await queue.current;
    await deleteTicketDraft(key).catch(() => setStorageError(true));
  }, [key]);
  useEffect(() => {
    if (dirty || !discarding.current) return;
    discarding.current = false;
    cleared.current = false;
  }, [dirty, restored]);
  return { ready, restored, storageError, restoreError, clear, resume, discard };
}
