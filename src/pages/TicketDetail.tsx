import { useMemo } from 'react';
import { ImageAdapterContext, ticketImageAdapter } from '@/lib/ticketImages';
import { useAuth } from '@/contexts/AuthContext';
import { RichTextEditor } from '@/components/ui/rich-text-editor';
import { useEffect, useState, useRef } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router';
import { format } from 'date-fns';
import { sv } from 'date-fns/locale';
import { ArrowLeft, Pencil, Trash2, Clock, User as UserIcon, Calendar, FileText, Paperclip, Download, Share2, Copy, Loader2, ListChecks, Plus, Camera, MoreVertical } from 'lucide-react';
import { ticketKeys } from '@/hooks/useTickets';
import { useTicketMutations } from '@/hooks/useTicketMutations';
import { useUsers } from '@/hooks/useUsers';
import { useTicketAttachments } from '@/hooks/useTicketAttachments';
import { useTicketChecklists, ChecklistItem } from '@/hooks/useTicketChecklists';
import { useChecklistTemplates } from '@/hooks/useChecklistTemplates';
import { useTicketSharing } from '@/hooks/useTicketSharing';
import { useTicketComments } from '@/hooks/useTicketComments';
import { useSettings } from '@/hooks/useSettings';
import { useTicketLinks } from '@/hooks/useTicketLinks';
import { useTicketHistory } from '@/hooks/useTicketHistory';
import { useTicketReminders } from '@/hooks/useTicketReminders';
import { addRecentlyViewedTicket } from '@/lib/recentlyViewed';
import { HtmlRenderer } from '@/components/HtmlRenderer';
import { migrateContent } from '@/lib/contentMigration';
import { parseServerDate } from '@/lib/date';
import { TicketChecklist } from '@/components/TicketChecklist';
import { TicketLoadError } from '@/components/TicketLoadError';
import { TicketComments } from '@/components/TicketComments';
import { TicketLinks } from '@/components/TicketLinks';
import { KBLinksSection } from '@/components/KBLinksSection';
import { TicketActivity } from '@/components/TicketActivity';
import { ReminderDialog } from '@/components/ReminderDialog';
import { ReminderList } from '@/components/ReminderList';
import { StatusBadge } from '@/components/StatusBadge';
import { PriorityBadge } from '@/components/PriorityBadge';
import { CategoryBadge } from '@/components/CategoryBadge';
import { SecureImage, SecureDownloadLink } from '@/components/SecureAttachment';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Popover,
  PopoverContent,
  PopoverAnchor,
} from '@/components/ui/popover';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { TicketStatus } from '@/types/ticket';
import { api } from '@/lib/api';
import { getErrorStatus } from '@/lib/apiErrorStatus';
import { mapTicketRow } from '@/lib/mapTicket';
import { STATUS_LABELS } from '@/lib/constants';
import { toast } from 'sonner';
import { Skeleton } from '@/components/ui/skeleton';
import { useQuery } from '@tanstack/react-query';

// Mount only one sharing surface: Popover from 640px, Sheet below it.
// Keep this aligned with Tailwind sm, not useIsMobile's 768px breakpoint.
function useIsAtOrAboveSm(): boolean {
  const [isDesktopRow, setIsDesktopRow] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 640
  );
  useEffect(() => {
    const mql = window.matchMedia('(min-width: 640px)');
    const onChange = () => setIsDesktopRow(mql.matches);
    mql.addEventListener('change', onChange);
    onChange();
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return isDesktopRow;
}

const formatFileSize = (bytes: number | null) => {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const hasVisibleContent = (html: string | null | undefined): boolean => {
  if (!html) return false;
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim().length > 0;
};

/**
 * Ärendevy: huvuddata, kommentarer, bilagor, checklista, länkar och
 * påminnelser. Varje sektion läser sin egen react-query-hook keyad på
 * ärende-id; sidan själv äger bara status-/tilldelningsändringar och
 * 404-/felhanteringen (TicketLoadError).
 */
const TicketDetail = () => {
  const { id } = useParams();
  const { user: currentUser } = useAuth();
  const solutionDraftKey = `ticket-solution:${currentUser?.id}:${id}`;
  const [solutionDraft, setSolutionDraft] = useState<string | null>(() => {
    try {
      const draft = sessionStorage.getItem(solutionDraftKey);
      // An empty editor draft must not mask a solution saved from another view/API.
      return hasVisibleContent(draft) ? draft : null;
    } catch { return null; }
  });
  useEffect(() => {
    try {
      if (solutionDraft === null) sessionStorage.removeItem(solutionDraftKey);
      else sessionStorage.setItem(solutionDraftKey, solutionDraft);
    } catch { /* Storage may be unavailable; the editor still retains its draft. */ }
  }, [solutionDraft, solutionDraftKey]);
  const [solutionEditing, setSolutionEditing] = useState(solutionDraft !== null);

  const navigate = useNavigate();
  const location = useLocation();
  // M9: detail-only mutations — does NOT mount useTickets()'s unfiltered list
  // query (which previously hit the backend's legacy LIMIT-1000 branch on
  // every ticket open just to reach update/delete).
  const { updateTicket, deleteTicket, isUpdating } = useTicketMutations();

  // Authoritative single-ticket query — the sole data source for this page.
  const { data: ticketDetail, isLoading: ticketDetailLoading, error: ticketDetailError, refetch: refetchTicket } = useQuery({
    queryKey: ticketKeys.detail(id || ''),
    queryFn: () => api.getTicket(id!),
    enabled: Boolean(id),
    staleTime: 1000 * 60 * 2,
    // Ett saknat ärende (404) blir inte bättre av ett nytt försök.
    retry: (failureCount, error) => getErrorStatus(error) !== 404 && failureCount < 1,
  });
  const { getUserById } = useUsers();
  const { attachments, uploadAttachment } = useTicketAttachments(id);
  const { items: checklistItems, addChecklistItem, updateChecklistItem, deleteChecklistItem, setItems: setChecklistItems } = useTicketChecklists(id);
  const { templates: checklistTemplates, fetchTemplates: fetchChecklistTemplates, createTemplate: createChecklistTemplate, applyTemplate: applyChecklistTemplate } = useChecklistTemplates();
  const { comments, total: commentsTotal, isLoading: commentsLoading, isError: commentsError, addComment, updateComment, deleteComment } = useTicketComments(id || '');
  const { twoWayEmailEnabled } = useSettings();
  const { links, isLoading: linksLoading, isError: linksError, addLink, deleteLink } = useTicketLinks(id || '');
  // Defer non-critical, below-the-fold data until the browser is idle after the
  // first paint, so it doesn't compete with the ticket + comments fetch on a
  // slow link (VPN/5G).
  const [deferSecondary, setDeferSecondary] = useState(false);
  const { history, isLoading: historyLoading } = useTicketHistory(id || '', deferSecondary);
  const { reminders, createReminder, deleteReminder, clearSentReminders } = useTicketReminders(id || '');
  const {
    isLoading: isShareLoading,
    isChecking: isShareChecking,
    shareUrl,
    expiresAt: shareExpiresAt,
    createShareLink,
    deleteShareLink,
    copyToClipboard,
    getExistingShare,
    setShareUrl
  } = useTicketSharing();
  const [sharePopoverOpen, setSharePopoverOpen] = useState(false);
  const [shareExpiresInDays, setShareExpiresInDays] = useState('30');
  const shareLinkInputRef = useRef<HTMLInputElement>(null);
  const shareExpiryTriggerRef = useRef<HTMLButtonElement>(null);
  const isDesktopShareRow = useIsAtOrAboveSm();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const pendingMenuAction = useRef<(() => void) | null>(null);
  const restoreMoreFocus = (event: Event) => {
    event.preventDefault();
    moreTriggerRef.current?.focus();
  };
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [pendingTemplateItems, setPendingTemplateItems] = useState<ChecklistItem[]>([]);
  const [ticketFieldValues, setTicketFieldValues] = useState<
    { field_name: string; field_label: string; field_value: string }[]
  >([]);

  // Single-ticket detail query is the sole source now (M9): the old list-cache
  // fallback came from useTickets()'s own unfiltered fetch (a distinct cache
  // key from any filtered TicketTable/Kanban view), so it was never actually
  // an "instant" hit off an existing cache — just a second full fetch.
  const ticket = ticketDetail ? mapTicketRow(ticketDetail) : null;
  const user = ticket ? getUserById(ticket.requesterId) : null;

  // Sync field_values from the authoritative single-ticket query
  useEffect(() => {
    if (!ticketDetail) return;
    if (ticketDetail.field_values && ticketDetail.field_values.length > 0) {
      setTicketFieldValues(ticketDetail.field_values);
    }
  }, [ticketDetail]);

  // Flip `deferSecondary` on once the browser is idle after first paint.
  useEffect(() => {
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (h: number) => void;
    });
    let handle: number;
    if (ric.requestIdleCallback) {
      handle = ric.requestIdleCallback(() => setDeferSecondary(true));
      return () => ric.cancelIdleCallback?.(handle);
    }
    handle = window.setTimeout(() => setDeferSecondary(true), 800);
    return () => clearTimeout(handle);
  }, []);

  // Checklist templates are only needed once the checklist UI is shown (it has
  // an "apply/save template" action). Don't fetch them for tickets without a
  // checklist on initial load. Fetch once when the section first becomes visible.
  const checklistVisible = checklistItems.length > 0 || checklistOpen;
  const templatesFetchedRef = useRef(false);
  useEffect(() => {
    if (checklistVisible && !templatesFetchedRef.current) {
      templatesFetchedRef.current = true;
      fetchChecklistTemplates();
    }
  }, [checklistVisible, fetchChecklistTemplates]);

  // Track recently viewed tickets
  useEffect(() => {
    if (!ticket?.id || !ticket?.title) return;
    addRecentlyViewedTicket(ticket.id, ticket.title);
  }, [ticket?.id, ticket?.title]);

  // Show skeleton while the single-ticket detail query is in-flight.
  if (ticketDetailLoading) {
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="space-y-2">
          <Skeleton className="h-8 w-2/3" />
          <div className="flex gap-3">
            <Skeleton className="h-5 w-20" />
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-5 w-24" />
          </div>
        </div>
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  // Loading is handled above, so a missing ticket means the query failed or
  // settled without data (404, or no id). This guard also narrows `ticket` to
  // non-null for all handlers below.
  if (!ticket) {
    return (
      <TicketLoadError error={ticketDetailError} onRetry={() => void refetchTicket()} />
    );
  }

  const handleStatusChange = async (status: TicketStatus) => {
    try {
      await updateTicket(ticket.id, { status });
      toast.success(`Status uppdaterad till ${STATUS_LABELS[status]}`);
    } catch { /* Mutationen visar felet. */ }
  };

  const saveSolution = async (resolve: boolean) => {
    const solution = solutionDraft ?? ticket.solution ?? '';
    if (!hasVisibleContent(solution)) { toast.error('Beskriv lösningen först'); return; }
    try {
      await updateTicket(ticket.id, { solution, ...(resolve ? { status: 'resolved' as const } : {}) });
      setSolutionDraft(null);
      setSolutionEditing(false);
      toast.success(resolve ? 'Lösningen sparad och ärendet markerat löst' : 'Lösningen sparad');
    } catch { /* Mutation displays the error; keep the draft for retry. */ }
  };

  const handleDelete = async () => {
    try {
      await deleteTicket(ticket.id);
      toast.success('Ärendet borttaget');
      navigate('/tickets');
    } catch { /* Mutationen visar felet. */ }
  };

  const handleShare = async () => {
    if (!ticket) return;

    // Kolla om en aktiv delningslänk redan finns — myntar INGEN ny.
    const existingToken = await getExistingShare(ticket.id);
    if (existingToken) {
      const url = `${window.location.origin}/shared/${existingToken}`;
      setShareUrl(url);
    } else {
      setShareUrl(null);
    }
    setSharePopoverOpen(true);
  };

  const handleCreateShareLink = async () => {
    if (!ticket) return;
    const url = await createShareLink(ticket.id, Number(shareExpiresInDays));
    if (url) {
      requestAnimationFrame(() => shareLinkInputRef.current?.select());
    }
  };

  const handleRevokeShareLink = async () => {
    if (!ticket) return;
    const success = await deleteShareLink(ticket.id);
    if (success) {
      requestAnimationFrame(() => shareExpiryTriggerRef.current?.focus());
    }
  };

  const handleCopyLink = () => {
    if (shareUrl) {
      copyToClipboard(shareUrl);
    }
  };

  // Shared by the desktop Popover and the mobile Sheet (below) — each surface
  // supplies its own heading (PopoverContent has none built in, Sheet has
  // SheetHeader/SheetTitle) so this renders only the functional part.
  function renderShareControls() {
    return (
      <div className="space-y-3">
        {isShareChecking ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Kontrollerar delningslänk…
          </div>
        ) : shareUrl ? (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Input
                ref={shareLinkInputRef}
                value={shareUrl}
                readOnly
                aria-label="Delningslänk"
                className="text-xs"
              />
              <Button
                size="icon"
                variant="outline"
                onClick={handleCopyLink}
                aria-label="Kopiera delningslänk"
              >
                <Copy className="w-4 h-4" />
              </Button>
            </div>
            {shareExpiresAt && (
              <p className="text-xs text-muted-foreground">
                Giltig till {format(parseServerDate(shareExpiresAt), 'PPP', { locale: sv })}
              </p>
            )}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  variant="destructive"
                  size="sm"
                  className="w-full gap-2"
                  disabled={isShareLoading}
                >
                  {isShareLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                  Återkalla länk
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Återkalla delningslänk?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Länken slutar omedelbart att fungera för alla som har den.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Avbryt</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={handleRevokeShareLink}
                    className={buttonVariants({ variant: 'destructive' })}
                  >
                    Återkalla
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="share-expiry" className="text-xs">
                Giltighetstid
              </Label>
              <Select value={shareExpiresInDays} onValueChange={setShareExpiresInDays}>
                <SelectTrigger id="share-expiry" ref={shareExpiryTriggerRef}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="7">7 dagar</SelectItem>
                  <SelectItem value="30">30 dagar</SelectItem>
                  <SelectItem value="90">90 dagar</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button
              className="w-full gap-2"
              onClick={handleCreateShareLink}
              disabled={isShareLoading}
            >
              {isShareLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Share2 className="w-4 h-4" />
              )}
              Skapa delningslänk
            </Button>
          </div>
        )}
      </div>
    );
  }

  const handleClone = () => {
    navigate('/tickets/new', {
      state: {
        cloneData: {
          title: ticket.title,
          description: ticket.description,
          category: ticket.category || 'none',
          priority: ticket.priority,
          templateId: ticket.templateId || null,
          customFieldValues: ticketFieldValues.length > 0
            ? ticketFieldValues.map(fv => ({
                field_name: fv.field_name,
                field_label: fv.field_label,
                field_value: fv.field_value,
              }))
            : [],
        },
      },
    });
    toast.success(`Formuläret förfyllt från ärende #${ticket.id}`);
  };

  const handleBack = () => {
    if (location.state?.from) {
      // Navigate back to source page (preserves filters/pagination)
      navigate(location.state.from);
    } else {
      navigate('/tickets');
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !ticket) return;
    const input = e.target;
    // Hooken validerar filen och visar felet; null betyder att uppladdningen misslyckades.
    if (await uploadAttachment(ticket.id, file)) toast.success('Foto uppladdat');
    // Reset input so same file can be re-selected
    input.value = '';
  };

  return (
    <>
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-2 sm:gap-4">
          <Button
            variant="ghost"
            className="gap-2"
            onClick={handleBack}
            aria-label="Tillbaka"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Tillbaka</span>
          </Button>
          <div className="flex items-center gap-2">
            <div className="[&>button]:min-h-11"><ReminderDialog onCreateReminder={createReminder} /></div>
            <Button
              variant="outline"
              className="gap-2 min-h-11 min-w-11"
              aria-label="Redigera ärende"
              onClick={() => navigate(`/tickets/${ticket.id}/edit`, {
                state: { from: location.state?.from || location.pathname + location.search }
              })}
            >
              <Pencil className="w-4 h-4" />
              <span className="hidden sm:inline">Redigera</span>
            </Button>
            <Popover open={isDesktopShareRow && sharePopoverOpen} onOpenChange={setSharePopoverOpen}>
              <PopoverAnchor asChild>
                <span className="inline-flex">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button ref={moreTriggerRef} variant="outline" className="gap-2 min-h-11" aria-label="Fler åtgärder">
                        <MoreVertical className="w-4 h-4" /> Mer
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      onCloseAutoFocus={(event) => {
                        const action = pendingMenuAction.current;
                        if (action) {
                          event.preventDefault();
                          pendingMenuAction.current = null;
                          // Open the next surface only after the menu releases focus.
                          requestAnimationFrame(action);
                        }
                      }}
                    >
                      <DropdownMenuItem disabled={isShareLoading || isShareChecking} onSelect={() => {
                        pendingMenuAction.current = () => { void handleShare(); };
                      }}>
                        <Share2 className="w-4 h-4 mr-2" /> Dela
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={handleClone}>
                        <Copy className="w-4 h-4 mr-2" /> Klona
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-destructive" onSelect={() => {
                        pendingMenuAction.current = () => setDeleteOpen(true);
                      }}>
                        <Trash2 className="w-4 h-4 mr-2" /> Ta bort
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </span>
              </PopoverAnchor>
              {isDesktopShareRow && (
                <PopoverContent className="w-80 max-w-[calc(100vw-2rem)]" align="end" aria-labelledby="share-heading" onCloseAutoFocus={restoreMoreFocus}>
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <h4 id="share-heading" className="font-medium text-sm">Dela ärende</h4>
                      <p className="text-xs text-muted-foreground">Vem som helst med länken kan se ärendet.</p>
                    </div>
                    {renderShareControls()}
                  </div>
                </PopoverContent>
              )}
            </Popover>
          </div>
        </div>

        {!isDesktopShareRow && (
          <Sheet open={sharePopoverOpen} onOpenChange={setSharePopoverOpen}>
            <SheetContent side="bottom" onCloseAutoFocus={restoreMoreFocus}>
              <SheetHeader>
                <SheetTitle>Dela ärende</SheetTitle>
                <SheetDescription>Vem som helst med länken kan se ärendet.</SheetDescription>
              </SheetHeader>
              <div className="mt-4">{renderShareControls()}</div>
            </SheetContent>
          </Sheet>
        )}
        <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
          <AlertDialogContent onCloseAutoFocus={restoreMoreFocus}>
            <AlertDialogHeader>
              <AlertDialogTitle>Ta bort ärende</AlertDialogTitle>
              <AlertDialogDescription>
                Är du säker på att du vill ta bort detta ärende? Denna åtgärd kan inte ångras.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Avbryt</AlertDialogCancel>
              <AlertDialogAction onClick={handleDelete}>Ta bort</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Card>
          <CardHeader className="pb-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1">
                <h1 className="module-h2 mb-2">{ticket.title}</h1>
                <div className="flex items-center gap-3 flex-wrap">
                  <StatusBadge status={ticket.status} />
                  <PriorityBadge priority={ticket.priority} />
                  <CategoryBadge category={ticket.category} />
                </div>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Quick Status Change */}
            <div className="space-y-4 p-4 bg-card border border-border rounded-lg">
              <div className="flex flex-wrap items-center gap-4">
                {currentUser && ticket.assignedTo !== currentUser.id && <Button variant="outline" disabled={isUpdating} onClick={async () => { try { await updateTicket(ticket.id, { assignedTo: currentUser.id }); toast.success('Ärendet är tilldelat dig'); } catch { /* Mutation reports error. */ } }}>Tilldela mig</Button>}
                {currentUser && ticket.assignedTo === currentUser.id && <span className="text-sm text-muted-foreground">Tilldelat mig</span>}
                {/* På mobil äger det fasta fältet längst ned statusvalet; här visas det bara från md. */}
                <div className="hidden md:contents">
                  <span className="text-sm font-medium">Status:</span>
                  <Select disabled={isUpdating} value={ticket.status} onValueChange={handleStatusChange}>
                    <SelectTrigger aria-label="Status" className="w-[160px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="open">Öppen</SelectItem>
                      <SelectItem value="in-progress">Pågående</SelectItem>
                      <SelectItem value="waiting">Väntar</SelectItem>
                      <SelectItem value="resolved">Löst</SelectItem>
                      <SelectItem value="closed">Stäng ärende</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            {/* Description / Dynamic fields */}
            <div>
              <h2 className="font-medium text-foreground mb-2">Beskrivning</h2>
              {ticketFieldValues.length > 0 ? (
                <div className="bg-secondary/30 border border-border p-4 rounded-lg space-y-4">
                  {ticketFieldValues.map((fv) => (
                    <div key={fv.field_name}>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">
                        {fv.field_label}
                      </p>
                      <HtmlRenderer content={migrateContent(fv.field_value || '(ej angivet)')} />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="bg-secondary/30 border border-border p-4 rounded-lg">
                  <HtmlRenderer content={migrateContent(ticket.description)} />
                </div>
              )}
            </div>

            <section className="border-t pt-4 space-y-3" aria-labelledby="solution-heading">
              <h2 id="solution-heading" className="font-medium">Lösning</h2>
              {hasVisibleContent(ticket.solution) && !solutionEditing ? <>
                <HtmlRenderer content={migrateContent(ticket.solution)} />
                <Button variant="outline" onClick={() => setSolutionEditing(true)}>Redigera lösning</Button>
              </> : <>
                <Label htmlFor="inline-solution">Hur löstes problemet?</Label>
                <RichTextEditor id="inline-solution" ariaLabel="Hur löstes problemet?" compact minHeight="100px" value={solutionDraft ?? migrateContent(ticket.solution || '')} onChange={setSolutionDraft} disabled={isUpdating} />
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" disabled={isUpdating} onClick={() => saveSolution(false)}>Spara lösning</Button>
                  <Button className="h-auto min-h-11 whitespace-normal text-left" disabled={isUpdating} onClick={() => saveSolution(true)}>{isUpdating ? 'Sparar…' : 'Spara lösning och markera löst'}</Button>
                </div>
              </>}
            </section>

            {/* Checklist — only expand when there are items or user opens it */}
            {checklistItems.length > 0 || checklistOpen ? (
              <div className="pt-4 border-t">
                <div className="border rounded-lg p-4">
                  <TicketChecklist
                    items={checklistItems}
                    onToggle={(itemId, completed) => updateChecklistItem(itemId, { completed })}
                    onDelete={(itemId) => deleteChecklistItem(itemId)}
                    onAdd={(label, parentId) => id ? addChecklistItem(id, label, { parent_id: parentId }) : undefined}
                    onUpdate={(itemId, updates) => updateChecklistItem(itemId, updates)}
                    readOnly={false}
                    templates={checklistTemplates}
                    onApplyTemplate={async (template) => {
                      if (!id) return;
                      const newItems = await applyChecklistTemplate(template.id, id);
                      if (newItems) setChecklistItems(newItems as ChecklistItem[]);
                    }}
                    onSaveAsTemplate={async (currentItems) => {
                      setPendingTemplateItems(currentItems);
                      setTemplateName('');
                      setTemplateDialogOpen(true);
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="pt-4 border-t">
                <button
                  onClick={() => setChecklistOpen(true)}
                  className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground active:opacity-70 transition-colors min-h-[44px] px-2 -mx-2"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <ListChecks className="w-3.5 h-3.5" />
                  Lägg till checklista
                </button>
              </div>
            )}

            {/* Reminders */}
            {reminders.length > 0 && (
              <div className="pt-4 border-t">
                <ReminderList
                  reminders={reminders}
                  onDeleteReminder={deleteReminder}
                  onClearSent={clearSentReminders}
                />
              </div>
            )}

            {/* Attachments */}
            {attachments.length > 0 && (
              <div className="pt-4 border-t">
                <div className="flex items-center gap-2 mb-3">
                  <Paperclip className="w-4 h-4 text-muted-foreground" />
                  <h2 className="font-medium text-foreground">
                    Bilagor ({attachments.length})
                  </h2>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {attachments.map((attachment) => {
                    const isImage = attachment.fileType?.startsWith('image/');
                    return (
                      <SecureDownloadLink
                        key={attachment.id}
                        fileId={attachment.id}
                        filename={attachment.fileName}
                        className="flex items-center gap-3 p-3 bg-muted/50 rounded-lg hover:bg-muted transition-colors group"
                      >
                        {isImage ? (
                          <SecureImage
                            fileId={attachment.id}
                            alt={attachment.fileName}
                            className="w-12 h-12 object-cover rounded"
                          />
                        ) : (
                          <div className="w-12 h-12 flex items-center justify-center bg-muted rounded">
                            <FileText className="w-6 h-6 text-muted-foreground" />
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate group-hover:underline">
                            {attachment.fileName}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatFileSize(attachment.fileSize)}
                          </p>
                        </div>
                        <Download className="w-4 h-4 text-muted-foreground opacity-60 group-hover:opacity-100 group-active:opacity-100 transition-opacity" />
                      </SecureDownloadLink>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Meta Info */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t">
              <div className="flex items-center gap-3">
                <UserIcon className="w-5 h-5 text-muted-foreground" />
                <div>
                  <p className="text-sm text-muted-foreground">Beställare</p>
                  <p className="font-medium">{user?.name || 'Okänd'}</p>
                  {user?.email && (
                    <p className="text-sm text-muted-foreground">{user.email}</p>
                  )}
                </div>
              </div>
              {ticket.companyName && (
                <div className="flex items-center gap-3">
                  <UserIcon className="w-5 h-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm text-muted-foreground">Företag</p>
                    <p className="font-medium">{ticket.companyName}</p>
                  </div>
                </div>
              )}
              {ticket.assignedToName && (
                <div className="flex items-center gap-3">
                  <UserIcon className="w-5 h-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm text-muted-foreground">Tilldelad</p>
                    <p className="font-medium">{ticket.assignedToName}</p>
                  </div>
                </div>
              )}
              <div className="flex items-center gap-3">
                <Calendar className="w-5 h-5 text-muted-foreground" />
                <div>
                  <p className="text-sm text-muted-foreground">Skapad</p>
                  <p className="font-medium">{format(ticket.createdAt, 'PPP', { locale: sv })}</p>
                  <p className="text-sm text-muted-foreground">{format(ticket.createdAt, 'p', { locale: sv })}</p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <Clock className="w-5 h-5 text-muted-foreground" />
                <div>
                  <p className="text-sm text-muted-foreground">Senast uppdaterad</p>
                  <p className="font-medium">{format(ticket.updatedAt, 'PPP', { locale: sv })}</p>
                </div>
              </div>
              {ticket.resolvedAt && (
                <div className="flex items-center gap-3">
                  <FileText className="w-5 h-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm text-muted-foreground">Löst</p>
                    <p className="font-medium">{format(ticket.resolvedAt, 'PPP', { locale: sv })}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Notes + Comments — unified internal communication section */}
            <div className="pt-4 border-t">
              {hasVisibleContent(ticket.notes) && (
                <div className="mb-4 bg-muted/40 border border-border p-4 rounded-lg">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Anteckning</span>
                    <button
                      onClick={() => navigate(`/tickets/${ticket.id}/edit`, {
                        state: { from: location.state?.from || location.pathname + location.search }
                      })}
                      className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                    >
                      Redigera
                    </button>
                  </div>
                  <HtmlRenderer content={migrateContent(ticket.notes!)} />
                </div>
              )}
              <TicketComments
                comments={comments}
                totalCount={commentsTotal}
                isLoading={commentsLoading}
                isError={commentsError}
                allowPublicReply={twoWayEmailEnabled}
                onAddComment={(content, isInternal) => addComment(content, isInternal).then(() => {})}
                onUpdateComment={updateComment}
                onDeleteComment={deleteComment}
              />
            </div>

            {/* Activity Log */}
            <div className="pt-4 border-t">
              {/* Visa laddningstillstånd även under defer-fönstret (innan
                  requestIdleCallback flippar deferSecondary) — annars visar
                  panelen felaktigt "Ingen aktivitet registrerad" en stund. */}
              <TicketActivity history={history} isLoading={historyLoading || !deferSecondary} />
            </div>

            {/* Linked KB Articles */}
            <div className="pt-4 border-t">
              <KBLinksSection ticketId={ticket.id} ticketTitle={ticket.title} />
            </div>

            {/* Linked Tickets */}
            <div className="pt-4 border-t">
              <TicketLinks
                links={links}
                isLoading={linksLoading}
                isError={linksError}
                currentTicketId={ticket.id}
                onAddLink={(targetTicketId) => addLink(targetTicketId).then(() => {})}
                onDeleteLink={deleteLink}
              />
            </div>
          </CardContent>
        </Card>
        {/* Spacer so the last content clears the fixed mobile quick-action bar */}
        <div aria-hidden className="h-24 md:hidden" />
      </div>
      {/* Template name dialog */}
      <Dialog open={templateDialogOpen} onOpenChange={setTemplateDialogOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Spara som mall</DialogTitle>
            <DialogDescription>Ge mallen ett tydligt namn så du hittar den lätt senare.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="template-name">Namn på mallen</Label>
            <Input
              id="template-name"
              placeholder="T.ex. Lösenordsåterställning"
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && templateName.trim()) {
                  // Prevent implicit form submit / double-fire of the create action
                  e.preventDefault();
                  const items = pendingTemplateItems
                    .filter(i => !i.parent_id)
                    .flatMap(parent => {
                      const children = pendingTemplateItems.filter(c => c.parent_id === parent.id);
                      return [
                        { label: parent.label },
                        ...children.map(c => ({ label: c.label, parent_label: parent.label })),
                      ];
                    });
                  createChecklistTemplate({ name: templateName.trim(), items });
                  setTemplateDialogOpen(false);
                }
              }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTemplateDialogOpen(false)}>Avbryt</Button>
            <Button
              disabled={!templateName.trim()}
              onClick={() => {
                const items = pendingTemplateItems
                  .filter(i => !i.parent_id)
                  .flatMap(parent => {
                    const children = pendingTemplateItems.filter(c => c.parent_id === parent.id);
                    return [
                      { label: parent.label },
                      ...children.map(c => ({ label: c.label, parent_label: parent.label })),
                    ];
                  });
                createChecklistTemplate({ name: templateName.trim(), items });
                setTemplateDialogOpen(false);
              }}
            >
              Spara
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mobile quick actions — fixed bar above bottom tab bar.
          Den runda "Nytt"-knappen i BottomTabBar sticker upp ca 18 px över tabbfältet; pb-[1.625rem]
          reserverar den ytan (knapp + 8 px luft) så att inget i fältet hamnar under den. */}
      <div className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))] inset-x-0 md:hidden bg-card border-t p-2 pb-[1.625rem] flex gap-2 z-40">
        <Select disabled={isUpdating} value={ticket.status} onValueChange={(s) => handleStatusChange(s as TicketStatus)}>
          <SelectTrigger aria-label="Ändra status" className="flex-1 h-11">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(['open', 'in-progress', 'waiting', 'resolved', 'closed'] as TicketStatus[]).map(s => (
              <SelectItem key={s} value={s}>
                {STATUS_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="shrink-0 cursor-pointer rounded-lg focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background">
          <Button size="sm" variant="outline" className="h-11 min-w-11 pointer-events-none" asChild>
            <span><Camera className="h-4 w-4 mr-1" /> Foto</span>
          </Button>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            aria-label="Ta foto"
            onChange={handlePhotoUpload}
          />
        </label>
      </div>
    </>
  );
};

const TicketDetailWithImages = () => {
  const { id } = useParams();
  const adapter = useMemo(() => ticketImageAdapter(id || ''), [id]);
  return <ImageAdapterContext.Provider value={adapter}><TicketDetail /></ImageAdapterContext.Provider>;
};
export default TicketDetailWithImages;
