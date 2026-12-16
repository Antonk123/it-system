import { useCallback, useEffect, useRef, useState } from 'react';
import { readTicketDraftRecord, writeTicketDraft, deleteTicketDraft, isValidTicketDraft } from '@/lib/ticketDraft';
import { registerUnsavedWork } from '@/registerSW';
import type { StoredTicketDraft } from '@/lib/ticketDraft';

interface DraftOptions {
  /**
   * Redigering: ärendets serverversion (`updated_at`) som formuläret fylls i från. Ett utkast med samma
   * bas återställs; ett med annan (eller saknad) bas raderas aldrig tyst utan väntar på användarens val.
   * Utelämnad (nytt ärende): utkastet återställs alltid.
   * Efter avgörandet sparas utkast med den bas som skickas in vid skrivtillfället: formuläret håller
   * den kvar på versionen ändringarna gjordes mot och flyttar den bara när ett orört formulär följer servern.
   */
  base?: string;
  /** Vänta med att avgöra utkastet tills serverversionen är känd. */
  hold?: boolean;
  /** Klon: återställ inget, spara inget och rör inte det befintliga utkastet (clear/discard gör ingenting). */
  skip?: boolean;
}

/**
 * Tillståndet gäller EN nyckel. Byts nyckeln ska konsumenten montera om (TicketForm och PublicTicketForm
 * har en `key` per utkastsnyckel), annars skulle det gamla formulärets värden kunna sparas under den nya.
 */
export function useTicketDraft<T>(key: string, value: T, dirty: boolean, restore: (value: T) => void, options: DraftOptions = {}) {
  const { base, hold = false, skip = false } = options;
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  // Ett utkast från en annan serverversion som användaren ännu inte har valt för.
  const [pendingDraft, setPendingDraft] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [loaded, setLoaded] = useState<{ draft: StoredTicketDraft<T> | null } | null>(null);
  const restoreRef = useRef(restore); restoreRef.current = restore;
  const latest = useRef(value); latest.current = value;
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const cleared = useRef(false);
  const hadContent = useRef(false);
  const pendingValue = useRef<T | null>(null);
  // Var formuläret redan osparat när det väntande utkastet visades, kom osparat-läget inte från användaren
  // (t.ex. normaliserade startvärden). Då ersätts utkastet inte förrän formuläret har varit rent en gång och
  // sedan ändras igen — den ändringen är användarens. Spärren släpps också när användaren väljer.
  const pendingLocked = useRef(false);
  // Satt från "Släng utkastet" tills formuläret är rent igen (se discard nedan).
  const discarding = useRef(false);
  const baseRef = useRef(base); baseRef.current = base;
  const skipRef = useRef(skip); skipRef.current = skip;
  const queue = useRef(Promise.resolve<unknown>(undefined));
  useEffect(() => {
    let active = true;
    cleared.current = false;
    if (skipRef.current) { setLoaded({ draft: null }); return () => { active = false; }; }
    readTicketDraftRecord<T>(key).then(draft => { if (active) setLoaded({ draft }); })
      .catch(() => { if (active) { setStorageError(true); setLoaded({ draft: null }); } });
    return () => { active = false; };
  }, [key]);
  // Avgörandet tas först när (vid redigering) serverversionen är laddad.
  useEffect(() => {
    if (!loaded || hold) return;
    const { draft } = loaded;
    setLoaded(null);
    if (draft) {
      if (!isValidTicketDraft(draft.value)) setRestoreError(true);
      else if (base !== undefined && draft.baseVersion !== base) {
        pendingValue.current = draft.value; pendingLocked.current = dirtyRef.current; setPendingDraft(true);
      } else {
        hadContent.current = true; restoreRef.current(draft.value); setRestored(true);
      }
    }
    setReady(true);
  }, [loaded, hold, base, key]);
  const save = useCallback(() => {
    if (cleared.current || skipRef.current) return;
    if (pendingValue.current && pendingLocked.current) return;
    const snapshot = latest.current;
    const version = baseRef.current;
    // Användaren har börjat skriva utan att välja: det gamla utkastet ersätts av det nya.
    if (pendingValue.current) { pendingValue.current = null; setPendingDraft(false); }
    queue.current = queue.current.then(() => writeTicketDraft(key, snapshot, version)).catch(() => setStorageError(true));
  }, [key]);
  useEffect(() => {
    if (!ready) return;
    if (pendingValue.current && pendingLocked.current) {
      if (!dirty) pendingLocked.current = false;
      return;
    }
    // Under en kastning är `dirty` fortfarande det gamla (formulärets state hinner inte ikapp förrän nästa
    // render); det får inte återaktivera sparandet, annars skrivs det återställda formuläret som nytt utkast.
    if (dirty && !discarding.current) hadContent.current = true;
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
    if (skipRef.current) return;
    cleared.current = true;
    await queue.current;
    await deleteTicketDraft(key).catch(() => setStorageError(true));
  }, [key]);
  const resume = useCallback(() => { cleared.current = false; }, []);
  /**
   * Släng utkastet (återställt eller väntande): radera det och sluta spara tills formuläret har
   * återställts (dirty blir false) — annars skulle det halvt återställda formuläret
   * hinna skrivas tillbaka som ett nytt utkast.
   */
  const discard = useCallback(async () => {
    if (skipRef.current) return;
    cleared.current = true;
    discarding.current = true;
    hadContent.current = false;
    pendingValue.current = null;
    pendingLocked.current = false;
    setRestored(false);
    setPendingDraft(false);
    await queue.current;
    await deleteTicketDraft(key).catch(() => setStorageError(true));
    if (!dirtyRef.current) { discarding.current = false; cleared.current = false; }
  }, [key]);
  useEffect(() => {
    if (dirty || !discarding.current) return;
    discarding.current = false;
    cleared.current = false;
  }, [dirty, restored]);
  /** Tillämpa ett väntande utkast från en annan serverversion (användaren valde "Återställ utkastet"). */
  const restorePending = useCallback(() => {
    const draft = pendingValue.current;
    if (!draft) return;
    pendingValue.current = null;
    pendingLocked.current = false;
    hadContent.current = true;
    restoreRef.current(draft);
    setPendingDraft(false);
    setRestored(true);
  }, []);
  return { ready, restored, pendingDraft, storageError, restoreError, clear, resume, discard, restorePending };
}
