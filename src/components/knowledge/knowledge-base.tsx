'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  ChevronDown,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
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
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import { AddKnowledgeDialog } from './add-knowledge-dialog';
import { MarkdownView } from './markdown-view';
import type {
  KnowledgeDocDetail,
  KnowledgeDocSummary,
  KnowledgeSourceType,
} from './types';

type SourceFilter = 'all' | NonNullable<KnowledgeSourceType>;

const SOURCE_KEYS: Record<Exclude<SourceFilter, 'all'>, string> = {
  paste: 'sourcePaste',
  web_page: 'sourceWebPage',
  web_crawl: 'sourceWebCrawl',
  markdown_upload: 'sourceMarkdown',
};

function sourceOf(doc: KnowledgeDocSummary): Exclude<SourceFilter, 'all'> {
  return doc.source_type ?? 'paste';
}

function hostnameOf(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/**
 * The knowledge-base library: document list (grouped by site for
 * crawls) on the left, rendered/RAW viewer on the right. Add flows
 * (paste / website scan / Markdown upload) live in AddKnowledgeDialog;
 * chunking, embedding and retrieval are unchanged server-side.
 */
export function KnowledgeBase({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('Settings.aiKnowledge');
  const [docs, setDocs] = useState<KnowledgeDocSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasEmbeddingsKey, setHasEmbeddingsKey] = useState(false);

  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<KnowledgeDocDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [viewMode, setViewMode] = useState<'preview' | 'edit'>('preview');
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  const fetchDocs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/knowledge');
      const data = await res.json();
      if (res.ok) setDocs(data.documents ?? []);
      else toast.error(data.error ?? t('loadFailed'));
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void fetchDocs();
    void (async () => {
      try {
        const res = await fetch('/api/ai/config');
        const data = await res.json().catch(() => ({}));
        setHasEmbeddingsKey(Boolean(data.has_embeddings_key));
      } catch {
        setHasEmbeddingsKey(false);
      }
    })();
  }, [fetchDocs]);

  const openDoc = useCallback(async (id: string) => {
    setSelectedId(id);
    setViewMode('preview');
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/ai/knowledge/${id}`);
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? t('openFailed'));
        setSelectedId(null);
        return;
      }
      setDetail(data);
      setEditTitle(data.title ?? '');
      setEditContent(data.content ?? '');
    } catch {
      toast.error(t('openFailed'));
      setSelectedId(null);
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  const handleAdded = useCallback(
    (firstId?: string) => {
      void fetchDocs().then(() => {
        if (firstId) void openDoc(firstId);
      });
    },
    [fetchDocs, openDoc],
  );

  const saveEdit = async () => {
    if (!detail || !editTitle.trim() || !editContent.trim()) {
      toast.error(t('titleContentRequired'));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/ai/knowledge/${detail.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: editTitle.trim(), content: editContent.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.warning) toast.warning(data.warning);
        else toast.success(t('saveSuccessUpdate'));
        setViewMode('preview');
        await fetchDocs();
        await openDoc(detail.id);
      } else {
        toast.error(data.error ?? t('saveFailed'));
      }
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const removeSelected = async () => {
    if (!detail) return;
    try {
      const res = await fetch(`/api/ai/knowledge/${detail.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(t('removeSuccess'));
        setDocs((d) => d.filter((x) => x.id !== detail.id));
        setDetail(null);
        setSelectedId(null);
      } else {
        toast.error(data.error ?? t('removeFailed'));
      }
    } catch {
      toast.error(t('removeFailed'));
    } finally {
      setDeleteOpen(false);
    }
  };

  const rescanSelected = async () => {
    if (!detail) return;
    setRescanning(true);
    try {
      const res = await fetch('/api/ai/knowledge/rescan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: detail.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        toast.success(t('rescanSuccess'));
        await fetchDocs();
        await openDoc(detail.id);
      } else {
        toast.error(data.error ?? t('rescanEmpty'));
      }
    } catch {
      toast.error(t('rescanEmpty'));
    } finally {
      setRescanning(false);
    }
  };

  const reindex = async () => {
    setReindexing(true);
    try {
      const res = await fetch('/api/ai/knowledge/reindex', { method: 'POST' });
      const data = await res.json();
      const failed: string[] = Array.isArray(data.failed) ? data.failed : [];
      const keywordOnly: string[] = Array.isArray(data.keyword_only) ? data.keyword_only : [];
      if (res.ok && failed.length > 0) {
        toast.error(
          t('reindexWithFailures', {
            reindexed: data.reindexed,
            total: data.total,
            failedCount: failed.length,
            titles: failed.map((id) => docs.find((d) => d.id === id)?.title ?? id).join(', '),
          }),
        );
      } else if (res.ok && data.success && keywordOnly.length > 0) {
        toast.warning(
          t('reindexKeywordOnly', {
            count: data.reindexed,
            keywordOnlyCount: keywordOnly.length,
          }),
        );
      } else if (res.ok && data.success) {
        toast.success(t('reindexSuccess', { count: data.reindexed }));
      } else {
        toast.error(data.error ?? t('reindexFailed'));
      }
    } catch {
      toast.error(t('reindexFailed'));
    } finally {
      setReindexing(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return docs.filter((doc) => {
      if (sourceFilter !== 'all' && sourceOf(doc) !== sourceFilter) return false;
      if (!q) return true;
      return (
        doc.title.toLowerCase().includes(q) ||
        (doc.source_url ?? '').toLowerCase().includes(q)
      );
    });
  }, [docs, query, sourceFilter]);

  const { flatDocs, crawlGroups } = useMemo(() => {
    const flat: KnowledgeDocSummary[] = [];
    const groups = new Map<string, KnowledgeDocSummary[]>();
    for (const doc of filtered) {
      if (sourceOf(doc) === 'web_crawl' && doc.source_url) {
        const host = hostnameOf(doc.source_url);
        const list = groups.get(host) ?? [];
        list.push(doc);
        groups.set(host, list);
      } else {
        flat.push(doc);
      }
    }
    return {
      flatDocs: flat,
      crawlGroups: [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    };
  }, [filtered]);

  const searching = query.trim().length > 0;
  const toggleGroup = (host: string) =>
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(host)) next.delete(host);
      else next.add(host);
      return next;
    });

  const docRow = (doc: KnowledgeDocSummary) => (
    <li key={doc.id}>
      <button
        type="button"
        onClick={() => void openDoc(doc.id)}
        className={cn(
          'w-full rounded-md px-3 py-2.5 text-left transition-colors hover:bg-muted/60',
          selectedId === doc.id && 'bg-primary/10',
        )}
      >
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {doc.title}
          </span>
          <Badge variant="secondary" className="shrink-0">
            {t(SOURCE_KEYS[sourceOf(doc)] as never)}
          </Badge>
        </span>
        {doc.source_url && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {doc.source_url}
          </span>
        )}
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {t('charsCount', { count: doc.char_count })}
          {' · '}
          {t('updatedLabel')} {new Date(doc.updated_at).toLocaleDateString()}
        </span>
      </button>
    </li>
  );

  const isWebDoc =
    detail && (detail.source_type === 'web_page' || detail.source_type === 'web_crawl');

  return (
    <div className="mt-6 space-y-3">
      {/* Search status line (semantic vs keyword) */}
      <p className="text-sm text-muted-foreground">
        {hasEmbeddingsKey ? (
          t('semanticSearchOn').trim()
        ) : (
          <>
            {t('semanticHintBefore')}
            <Link href="/agents" className="font-medium text-primary hover:underline">
              {t('semanticHintLink')}
            </Link>
            {t('semanticHintAfter')}
          </>
        )}
      </p>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="pl-8"
          />
        </div>
        <Select value={sourceFilter} onValueChange={(v) => setSourceFilter(v as SourceFilter)}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('filterAll')}</SelectItem>
            <SelectItem value="paste">{t('sourcePaste')}</SelectItem>
            <SelectItem value="web_page">{t('sourceWebPage')}</SelectItem>
            <SelectItem value="web_crawl">{t('sourceWebCrawl')}</SelectItem>
            <SelectItem value="markdown_upload">{t('sourceMarkdown')}</SelectItem>
          </SelectContent>
        </Select>
        {canEdit && hasEmbeddingsKey && docs.length > 0 && (
          <Button variant="ghost" size="sm" onClick={reindex} disabled={reindexing}>
            {reindexing ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            {t('reindex')}
          </Button>
        )}
        {canEdit && (
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> {t('addKnowledge')}
          </Button>
        )}
      </div>

      {loading ? (
        <div className="flex items-center py-8 text-sm text-muted-foreground">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : docs.length === 0 ? (
        <div className="rounded-md border border-border p-6 text-center">
          <p className="text-base font-medium text-foreground">{t('emptyTitle')}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{t('emptyBody')}</p>
          {canEdit && (
            <Button size="sm" className="mt-4" onClick={() => setAddOpen(true)}>
              <Plus className="mr-2 h-4 w-4" /> {t('addKnowledge')}
            </Button>
          )}
        </div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(300px,380px)_1fr]">
          {/* Left: document list */}
          <div className="rounded-md border border-border p-2">
            {filtered.length === 0 ? (
              <p className="px-2 py-6 text-center text-sm text-muted-foreground">{t('noResults')}</p>
            ) : (
              <div className="space-y-3">
                {flatDocs.length > 0 && <ul className="space-y-0.5">{flatDocs.map(docRow)}</ul>}
                {crawlGroups.map(([host, groupDocs]) => {
                  const expanded = searching || expandedGroups.has(host);
                  return (
                    <div key={host} className="rounded-md border border-border">
                      <button
                        type="button"
                        onClick={() => toggleGroup(host)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/60"
                      >
                        <ChevronDown
                          className={cn(
                            'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
                            expanded && 'rotate-180',
                          )}
                        />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                          {host}
                        </span>
                        <Badge variant="secondary" className="shrink-0">
                          {t('groupPages', { count: groupDocs.length })}
                        </Badge>
                      </button>
                      {expanded && (
                        <ul className="space-y-0.5 border-t border-border p-1">
                          {groupDocs.map(docRow)}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: viewer */}
          <div className="min-w-0 rounded-md border border-border p-4">
            {detailLoading ? (
              <div className="flex items-center py-8 text-sm text-muted-foreground">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t('loading')}
              </div>
            ) : !detail ? (
              <p className="py-8 text-center text-sm text-muted-foreground">{t('noDocs')}</p>
            ) : viewMode === 'edit' ? (
              <div className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor="kb-edit-title">{t('editDocTitle')}</Label>
                  <Input
                    id="kb-edit-title"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    disabled={saving}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="kb-edit-content">{t('editDocContent')}</Label>
                  <Textarea
                    id="kb-edit-content"
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                    rows={20}
                    className="font-mono text-xs"
                    disabled={saving}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setViewMode('preview')} disabled={saving}>
                    {t('cancel')}
                  </Button>
                  <Button onClick={saveEdit} disabled={saving || !canEdit}>
                    {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {t('saveDoc')}
                  </Button>
                </div>
              </div>
            ) : (
              <div>
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-base font-semibold text-foreground">
                      {detail.title}
                    </h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant="secondary">
                        {t(SOURCE_KEYS[sourceOf(detail)] as never)}
                      </Badge>
                      <span>
                        {t('charsCount', { count: detail.content.length })}
                        {' · '}
                        {t('updatedLabel')} {new Date(detail.updated_at).toLocaleString()}
                      </span>
                      {detail.source_url && (
                        <a
                          href={detail.source_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          {t('openOriginal')} <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    {detail.source_url && (
                      <p className="mt-1 truncate text-xs text-muted-foreground">
                        {detail.source_url}
                      </p>
                    )}
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 gap-1">
                      {isWebDoc && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={rescanSelected}
                          disabled={rescanning}
                        >
                          {rescanning ? (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          ) : (
                            <RefreshCw className="mr-2 h-4 w-4" />
                          )}
                          {rescanning ? t('rescanning') : t('rescan')}
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setEditTitle(detail.title);
                          setEditContent(detail.content);
                          setViewMode('edit');
                        }}
                      >
                        <Pencil className="mr-2 h-4 w-4" /> {t('editDoc')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setDeleteOpen(true)}
                      >
                        <Trash2 className="mr-2 h-4 w-4" /> {t('deleteDoc')}
                      </Button>
                    </div>
                  )}
                </div>

                <div className="mt-3 flex gap-1 border-b border-border">
                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(viewMode === 'preview' && 'bg-muted')}
                    onClick={() => setViewMode('preview')}
                  >
                    {t('previewTab')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditTitle(detail.title);
                      setEditContent(detail.content);
                      setViewMode('edit');
                    }}
                  >
                    {t('rawTab')}
                  </Button>
                </div>

                <div className="mt-3 max-h-[65vh] overflow-y-auto pr-1">
                  <MarkdownView content={detail.content} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <AddKnowledgeDialog open={addOpen} onOpenChange={setAddOpen} onAdded={handleAdded} />

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {detail ? t('deleteConfirmBody', { title: detail.title }) : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={removeSelected}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t('deleteDoc')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
