import { useState, useCallback, useEffect, useRef, lazy, Suspense } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Link } from 'react-router';
import { Plus, Download, Upload, LayoutGrid, Columns, Building2, Loader2, Inbox, Ellipsis, Check } from 'lucide-react';
import { useTickets } from '@/hooks/useTickets';
import { useUsers } from '@/hooks/useUsers';
import { useCompanies } from '@/hooks/useCompanies';
import { useAuth } from '@/contexts/AuthContext';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTicketListNavigation } from '@/hooks/useTicketListNavigation';
import { TicketViewNavigation } from '@/components/TicketViewNavigation';
import { TicketTable } from '@/components/TicketTable';
import { PaginationControls } from '@/components/PaginationControls';
import { ImportDialog } from '@/components/ImportDialog';
import { UnifiedFilterBar } from '@/components/UnifiedFilterBar';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ticketViews } from '@/lib/ticketNavigation';
import { PriorityBadge } from '@/components/PriorityBadge';
import { StatusBadge } from '@/components/StatusBadge';
import { TicketStatus } from '@/types/ticket';
import { cn } from '@/lib/utils';
import { STATUS_LABELS, PRIORITY_LABELS } from '@/lib/constants';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { safeStorage } from '@/lib/safeStorage';
import { EmptyState } from '@/components/EmptyState';

// KanbanView laddas lazy — drar in dnd-vendor (~48 kB) som inte behövs i tabell-vy
const KanbanView = lazy(() => import('@/components/KanbanView').then(m => ({ default: m.KanbanView })));

const listContainer = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.05 } },
};

const TicketList = () => {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const { user } = useAuth();
  const {
    statuses: selectedStatuses, mine, page, pageSize, search, priorityFilter, categoryFilter,
    dateFrom, dateTo, dateField, checklistFilter, companyFilter, sortKey, sortDirection,
    selectedIds, setSelectedIds, updateFilters, handlePageChange, handlePageSizeChange,
    handleSortChange, handleTicketClick,
  } = useTicketListNavigation(50);
  const [compactView, setCompactView] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  // Importdialogen öppnas från "Mer"-menyn, som stängs; ge fokus tillbaka till "Mer" när dialogen stängs.
  const importWasOpen = useRef(false);
  useEffect(() => {
    if (importWasOpen.current && !importDialogOpen) requestAnimationFrame(() => moreButtonRef.current?.focus());
    importWasOpen.current = importDialogOpen;
  }, [importDialogOpen]);
  const [viewMode, setViewMode] = useState<'table' | 'kanban'>(() => {
    const saved = safeStorage.getItem('ticket_view_mode');
    return (saved as 'table' | 'kanban') || 'table';
  });


  // Save view preference to localStorage
  useEffect(() => {
    safeStorage.setItem('ticket_view_mode', viewMode);
  }, [viewMode]);

  // Fetch with pagination
  const { tickets, pagination, isLoading, isError, updateTicket, bulkUpdateTickets, refetch } = useTickets({
    page,
    limit: pageSize,
    status: selectedStatuses.join(','),
    priority: priorityFilter,
    category: categoryFilter,
    search,
    dateFrom,
    dateTo,
    dateField,
    checklist: checklistFilter,
    sortBy: sortKey,
    sortDir: sortDirection,
    company_id: companyFilter,
    assigned_to: mine && user?.id ? user.id : undefined,
  });

  const { users } = useUsers();
  const { companies } = useCompanies();

  // Ett sidbyte bygger om listan (och sidnumreringen) medan nästa sida hämtas, så knappen som hade
  // fokus försvinner. Flytta fokus till rubriken när sidan är laddad i stället för att tappa det till body.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeadingWhenLoaded = useRef(false);
  useEffect(() => {
    if (!focusHeadingWhenLoaded.current || isLoading) return;
    focusHeadingWhenLoaded.current = false;
    headingRef.current?.focus({ preventScroll: true });
  });
  const onPageChange = useCallback((newPage: number) => { focusHeadingWhenLoaded.current = true; handlePageChange(newPage); }, [handlePageChange]);
  const onPageSizeChange = useCallback((newSize: number) => { focusHeadingWhenLoaded.current = true; handlePageSizeChange(newSize); }, [handlePageSizeChange]);

  const handleStatusChange = useCallback(async (ticketId: string, status: TicketStatus) => {
    try {
      await updateTicket(ticketId, { status });
      if (selectedStatuses.includes(status)) {
        toast.success(`Status uppdaterad till ${STATUS_LABELS[status]}`);
      } else {
        // Kortet försvinner ur aktuell flik: tala om var det finns nu.
        const destination = ticketViews.find(view => (view.statuses as readonly TicketStatus[]).includes(status));
        toast.success(`Ärendet flyttades till ${STATUS_LABELS[status]} och visas under ${destination?.label ?? STATUS_LABELS[status]}.`);
      }
    } catch { /* Mutationen visar felet. */ }
  }, [updateTicket, selectedStatuses]);

  const handleBulkAction = useCallback(async (ids: string[], updates: { status?: TicketStatus; priority?: string; category_id?: string | null }) => {
    try {
      const result = await bulkUpdateTickets(ids, updates);
      toast.success(`${result?.updated ?? ids.length} ärenden uppdaterade`);
    } catch { /* Mutationen visar felet. */ }
  }, [bulkUpdateTickets]);

  const handleExport = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (selectedStatuses.length > 0) params.append('status', selectedStatuses.join(','));
      if (priorityFilter && priorityFilter !== 'all') params.append('priority', priorityFilter);
      if (categoryFilter && categoryFilter !== 'all') params.append('category', categoryFilter);
      if (search) params.append('search', search);
      if (dateFrom) params.append('dateFrom', dateFrom);
      if (dateTo) params.append('dateTo', dateTo);
      if (dateField && dateField !== 'created_at') params.append('dateField', dateField);
      if (checklistFilter && checklistFilter !== 'all') params.append('checklist', checklistFilter);
      if (companyFilter && companyFilter !== 'all') params.append('company_id', companyFilter);
      if (mine && user?.id) params.append('assigned_to', user.id);
      const queryString = params.toString() ? `?${params.toString()}` : '';

      await api.exportTickets(queryString);
      toast.success('Excel-export lyckades!');
    } catch (error) {
      if (import.meta.env.DEV) console.error('Export failed:', error);
      toast.error('Misslyckades att exportera ärenden');
    }
  }, [selectedStatuses, priorityFilter, categoryFilter, search, dateFrom, dateTo, dateField, checklistFilter, companyFilter, mine, user?.id]);

  return (
    <>
      <ImportDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        onSuccess={refetch}
      />
      <div className="space-y-6">
        <TicketViewNavigation />
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 ref={headingRef} tabIndex={-1} className="module-h1 text-foreground outline-hidden">Ärenden</h1>
            {pagination && pagination.total > 0 && (
              <p className="text-muted-foreground mt-1">
                Visar {((pagination.page - 1) * pagination.limit) + 1}-
                {Math.min(pagination.page * pagination.limit, pagination.total)} av {pagination.total} ärenden
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Popover open={moreOpen} onOpenChange={setMoreOpen}>
              <PopoverTrigger asChild>
                <Button ref={moreButtonRef} variant="outline" className="min-h-11"><Ellipsis aria-hidden="true" />Mer</Button>
              </PopoverTrigger>
              {/* collisionPadding håller menyn inom skärmen även när "Mer" ligger längst till vänster (375 px). */}
              <PopoverContent aria-label="Fler åtgärder" align="end" collisionPadding={16} className="flex w-64 max-w-[calc(100vw-2rem)] flex-col gap-2 p-3">
                {/* Kanban has no mobile-optimized layout yet — the card list below
                    is the only view on narrow screens, so the toggle that switches
                    between two desktop-only views has nothing to do there. */}
                <div role="group" aria-label="Vy" className="hidden md:flex flex-col gap-2">
                  <div className="flex gap-2">
                    {([['table', 'Tabell', Columns], ['kanban', 'Kanban', LayoutGrid]] as const).map(([mode, label, Icon]) => (
                      <Button
                        key={mode}
                        variant={viewMode === mode ? 'default' : 'outline'}
                        size="sm"
                        aria-pressed={viewMode === mode}
                        onClick={() => { setViewMode(mode); setMoreOpen(false); }}
                        className="h-8 flex-1 gap-2"
                      >
                        {viewMode === mode ? <Check className="w-4 h-4" aria-hidden="true" /> : <Icon className="w-4 h-4" aria-hidden="true" />}
                        {label}
                      </Button>
                    ))}
                  </div>
                  {viewMode === 'table' && (
                    <Button
                      variant={compactView ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={compactView}
                      onClick={() => { setCompactView((prev) => !prev); setMoreOpen(false); }}
                      className="h-8 gap-2"
                    >
                      {compactView && <Check className="w-4 h-4" aria-hidden="true" />}
                      Kompakt vy
                    </Button>
                  )}
                </div>
                <Button
                  variant="outline"
                  onClick={() => { setMoreOpen(false); void handleExport(); }}
                  className="min-h-11 gap-2 md:min-h-10"
                >
                  <Download className="w-4 h-4" />
                  Exportera
                </Button>
                <Button
                  variant="outline"
                  onClick={() => { setMoreOpen(false); setImportDialogOpen(true); }}
                  className="min-h-11 gap-2 md:min-h-10"
                >
                  <Upload className="w-4 h-4" />
                  Importera
                </Button>
              </PopoverContent>
            </Popover>
            <Link to="/tickets/new">
              <Button className="gap-2">
                <Plus className="w-4 h-4" />
                Nytt ärende
              </Button>
            </Link>
          </div>
        </div>

        {/* Unified Filter Bar */}
        <div>
        <UnifiedFilterBar
          companyActive={companyFilter !== 'all'}
          companyControl={          <Select value={companyFilter} onValueChange={value => updateFilters({ company_id: value })}>
            <SelectTrigger aria-label="Filtrera på företag" className="w-[180px]">
              <Building2 className="mr-2 h-4 w-4 shrink-0" />
              <SelectValue placeholder="Alla företag" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Alla företag</SelectItem>
              {companies.map(c => (
                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>}
          mine={mine}
          onMineChange={(value) => updateFilters({ mine: value ? '1' : '' })}
          search={search}
          priorityFilter={priorityFilter}
          categoryFilter={categoryFilter}
          checklistFilter={checklistFilter}
          dateFrom={dateFrom}
          dateTo={dateTo}
          dateField={dateField}
          hideDateFieldSelector={selectedStatuses.every(status => status === 'resolved' || status === 'closed')}
          onChange={updateFilters}
          onClearAll={() => updateFilters({
            search: '', mine: '', priority: 'all', category: 'all', company_id: 'all',
            checklist: '', dateFrom: '', dateTo: '', dateField: 'created_at'
          })}
          searchPlaceholder="Sök ärenden..."
        />
        </div>

        {/* Loading state / content with crossfade */}
        <AnimatePresence mode="wait">
        {isLoading && tickets.length === 0 ? (
          <motion.div
            key="skeleton"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            {/* Mobile skeleton */}
            <div className="md:hidden space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="bg-card rounded-lg border border-border p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <Skeleton className="h-5 w-3/4" />
                    <Skeleton className="h-5 w-16" />
                  </div>
                  <div className="flex items-center gap-4">
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-4 w-20" />
                  </div>
                </div>
              ))}
            </div>
            {/* Desktop skeleton */}
            <div className="hidden md:block space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="flex items-center gap-4 p-3">
                  <Skeleton className="h-5 w-48" />
                  <Skeleton className="h-5 w-16" />
                  <Skeleton className="h-5 w-12" />
                  <Skeleton className="h-5 w-16" />
                </div>
              ))}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="content"
            initial={prefersReducedMotion ? false : 'hidden'}
            animate={prefersReducedMotion ? false : 'visible'}
            variants={listContainer}
          >
            <div className={cn('relative', isLoading && 'opacity-50 pointer-events-none')}>
              {/* Refetch overlay — rows already shown, a new page/filter is loading */}
              {isLoading && tickets.length > 0 && (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-start justify-center pt-24">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" aria-label="Laddar ärenden" />
                </div>
              )}
              {/* Mobile: Card list */}
              <div className="md:hidden space-y-2">
                {isError ? (
                  <div className="text-center py-12 space-y-2">
                    <p className="text-destructive text-sm">Kunde inte hämta ärenden</p>
                    <Button variant="outline" size="sm" onClick={refetch}>Försök igen</Button>
                  </div>
                ) : tickets.length === 0 ? (
                  <EmptyState
                    icon={<Inbox />}
                    title="Inga ärenden hittades"
                    description="Prova att justera dina filter eller skapa ett nytt ärende."
                  />
                ) : (
                  tickets.map(ticket => (
                    <button
                      key={ticket.id}
                      type="button"
                      onClick={() => handleTicketClick(ticket.id)}
                      className="w-full text-left p-3 rounded-lg border bg-card active:bg-muted/50 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                      aria-label={`Öppna ärende ${ticket.title}, prioritet ${PRIORITY_LABELS[ticket.priority] ?? ticket.priority}, status ${STATUS_LABELS[ticket.status] ?? ticket.status}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium line-clamp-1 flex-1">{ticket.title}</span>
                        <PriorityBadge priority={ticket.priority} className="shrink-0" />
                      </div>
                      <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                        <StatusBadge status={ticket.status} />
                        {ticket.companyName && (
                          <span className="text-xs text-muted-foreground">{ticket.companyName}</span>
                        )}
                      </div>
                    </button>
                  ))
                )}
                {/* Mobile pagination */}
                {pagination && pagination.totalPages > 1 && (
                  <PaginationControls
                    currentPage={pagination.page}
                    totalPages={pagination.totalPages}
                    pageSize={pageSize}
                    onPageChange={onPageChange}
                    onPageSizeChange={onPageSizeChange}
                  />
                )}
              </div>

              {/* Desktop: Table or Kanban */}
              <div className="hidden md:block">
                {isError ? (
                  <div className="text-center py-16 space-y-2">
                    <p className="text-destructive text-sm">Kunde inte hämta ärenden</p>
                    <Button variant="outline" size="sm" onClick={refetch}>Försök igen</Button>
                  </div>
                ) : viewMode === 'table' ? (
                  <>
                    <TicketTable
                      tickets={tickets}
                      users={users}
                      sortKey={sortKey}
                      sortDirection={sortDirection}
                      onSortChange={handleSortChange}
                      compact={compactView}
                      selectedIds={selectedIds}
                      onSelectionChange={setSelectedIds}
                      onBulkAction={handleBulkAction}
                      // Only the table view shows the checklist column, so only it
                      // needs the checklist-progress fetch. (Kanban uses KanbanView,
                      // not TicketTable, so there's no false-case here.)
                      checklistVisible={true}
                    />
                    {pagination && pagination.totalPages > 1 && (
                      <PaginationControls
                        currentPage={pagination.page}
                        totalPages={pagination.totalPages}
                        pageSize={pageSize}
                        onPageChange={onPageChange}
                        onPageSizeChange={onPageSizeChange}
                      />
                    )}
                  </>
                ) : (
                  <>
                  <Suspense fallback={
                    <div className="flex items-center justify-center py-16">
                      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
                    </div>
                  }>
                    <KanbanView
                      tickets={tickets}
                      onStatusChange={handleStatusChange}
                      onTicketClick={handleTicketClick}
                    />
                  </Suspense>
                  {pagination && pagination.totalPages > 1 && (
                    <PaginationControls
                      currentPage={pagination.page}
                      totalPages={pagination.totalPages}
                      pageSize={pageSize}
                      onPageChange={onPageChange}
                      onPageSizeChange={onPageSizeChange}
                    />
                  )}
                  </>
                )}
              </div>
            </div>
          </motion.div>
        )}
        </AnimatePresence>
      </div>
    </>
  );
};

export default TicketList;
