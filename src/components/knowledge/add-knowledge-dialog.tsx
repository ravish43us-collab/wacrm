'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Globe, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { ImportResultItem, ScannedPageItem } from './types';

type ScanMode = 'single' | 'crawl';

const REASON_KEYS: Record<string, string> = {
  needs_js_rendering: 'reasonNeedsJs',
  too_little_content: 'reasonTooLittle',
  empty_content: 'reasonEmptyContent',
  robots: 'reasonRobots',
  path: 'reasonPath',
  non_html: 'reasonNonHtml',
  blocked_url: 'reasonBlocked',
  fetch_failed: 'reasonFetchFailed',
  http_error: 'reasonFetchFailed',
  save_failed: 'reasonSaveFailed',
  file_too_large: 'reasonFileTooLarge',
  unsupported_file_type: 'reasonUnsupportedFile',
};

interface ScanResponse {
  pages?: ScannedPageItem[];
  truncated?: boolean;
}

/**
 * Source picker for new knowledge: paste text (the original flow),
 * website URL (scan → preview → import), or Markdown file upload.
 * Website scans save nothing until the user confirms the preview;
 * the import route then re-fetches and upserts by source URL.
 */
export function AddKnowledgeDialog({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the first imported/created document id (if any). */
  onAdded: (firstId?: string) => void;
}) {
  const t = useTranslations('Settings.aiKnowledge');
  const [tab, setTab] = useState<'paste' | 'website' | 'upload'>('paste');

  // Paste state
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteContent, setPasteContent] = useState('');
  const [savingPaste, setSavingPaste] = useState(false);

  // Website state
  const [url, setUrl] = useState('');
  const [mode, setMode] = useState<ScanMode>('single');
  const [maxPages, setMaxPages] = useState('25');
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [scanPages, setScanPages] = useState<ScannedPageItem[] | null>(null);
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(new Set());
  const [webResults, setWebResults] = useState<ImportResultItem[] | null>(null);

  // Upload state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadResults, setUploadResults] = useState<ImportResultItem[] | null>(null);

  const reasonText = (reason?: string) => {
    if (!reason) return '';
    const key = REASON_KEYS[reason];
    return key ? t(key as never) : reason;
  };

  const statusLabel = (status: ScannedPageItem['status']) =>
    status === 'ok'
      ? t('statusOk')
      : status === 'empty'
        ? t('statusEmpty')
        : status === 'skipped'
          ? t('statusSkipped')
          : t('statusFailed');

  const summarize = (results: ImportResultItem[]) => ({
    imported: results.filter((r) => r.status === 'imported').length,
    updated: results.filter((r) => r.status === 'updated').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    failed: results.filter((r) => r.status === 'failed').length,
  });

  const savePaste = async () => {
    if (!pasteTitle.trim() || !pasteContent.trim()) {
      toast.error(t('titleContentRequired'));
      return;
    }
    setSavingPaste(true);
    try {
      const res = await fetch('/api/ai/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: pasteTitle.trim(), content: pasteContent.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.warning) toast.warning(data.warning);
        else toast.success(t('saveSuccessNew'));
        setPasteTitle('');
        setPasteContent('');
        onAdded(data.id);
      } else {
        toast.error(data.error ?? t('saveFailed'));
      }
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSavingPaste(false);
    }
  };

  const runScan = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    setScanning(true);
    setScanPages(null);
    setWebResults(null);
    try {
      const res = await fetch('/api/ai/knowledge/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          mode,
          ...(mode === 'crawl'
            ? { maxPages: Math.min(Math.max(parseInt(maxPages, 10) || 25, 1), 25), maxDepth: 2 }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as ScanResponse & { error?: string };
      if (!res.ok) {
        toast.error(data.error ?? t('scanFailed'));
        return;
      }
      const pages = data.pages ?? [];
      setScanPages(pages);
      setSelectedUrls(new Set(pages.filter((p) => p.status === 'ok').map((p) => p.url)));
    } catch {
      toast.error(t('scanFailed'));
    } finally {
      setScanning(false);
    }
  };

  const runImport = async () => {
    const urls = [...selectedUrls];
    if (urls.length === 0) return;
    setImporting(true);
    try {
      const res = await fetch('/api/ai/knowledge/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urls,
          sourceType: mode === 'crawl' ? 'web_crawl' : 'web_page',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('saveFailed'));
        return;
      }
      const results: ImportResultItem[] = data.results ?? [];
      setWebResults(results);
      toast.success(t('importDone', summarize(results)));
      const firstId = results.find((r) => r.id)?.id;
      onAdded(firstId);
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setImporting(false);
    }
  };

  const runUpload = async () => {
    if (files.length === 0) return;
    setUploading(true);
    try {
      const documents = await Promise.all(
        files.map(async (file) => ({
          filename: file.name,
          content: await file.text(),
        })),
      );
      const res = await fetch('/api/ai/knowledge/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documents }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('saveFailed'));
        return;
      }
      const results: ImportResultItem[] = data.results ?? [];
      setUploadResults(results);
      toast.success(t('importDone', summarize(results)));
      const firstId = results.find((r) => r.id)?.id;
      onAdded(firstId);
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setUploading(false);
    }
  };

  const toggleUrl = (pageUrl: string, checked: boolean) => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      if (checked) next.add(pageUrl);
      else next.delete(pageUrl);
      return next;
    });
  };

  const resultsList = (results: ImportResultItem[]) => (
    <ul className="divide-y divide-border rounded-md border border-border">
      {results.map((r, i) => (
        <li key={`${r.url ?? r.filename ?? r.title ?? 'item'}-${i}`} className="px-3 py-2">
          <div className="flex items-center gap-2">
            <Badge variant={r.status === 'failed' ? 'destructive' : 'secondary'}>
              {r.status === 'imported'
                ? t('statusOk')
                : r.status === 'updated'
                  ? t('updatedLabel')
                  : r.status === 'skipped'
                    ? t('statusSkipped')
                    : t('statusFailed')}
            </Badge>
            <span className="min-w-0 truncate text-sm text-foreground">
              {r.title ?? r.filename ?? r.url}
            </span>
          </div>
          {r.reason && (
            <p className="mt-0.5 text-xs text-muted-foreground">{reasonText(r.reason)}</p>
          )}
          {r.warning && <p className="mt-0.5 text-xs text-muted-foreground">{t('keywordSearchOn')}</p>}
        </li>
      ))}
    </ul>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('addKnowledge')}</DialogTitle>
          <DialogDescription>{t('pageDescription')}</DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <TabsList>
            <TabsTrigger value="paste">{t('tabPaste')}</TabsTrigger>
            <TabsTrigger value="website">{t('tabWebsite')}</TabsTrigger>
            <TabsTrigger value="upload">{t('tabUpload')}</TabsTrigger>
          </TabsList>

          <TabsContent value="paste" className="mt-4 space-y-3">
            <div className="space-y-2">
              <Label htmlFor="kb-new-title">{t('editDocTitle')}</Label>
              <Input
                id="kb-new-title"
                value={pasteTitle}
                onChange={(e) => setPasteTitle(e.target.value)}
                placeholder={t('newDocTitlePlaceholder')}
                disabled={savingPaste}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="kb-new-content">{t('editDocContent')}</Label>
              <Textarea
                id="kb-new-content"
                value={pasteContent}
                onChange={(e) => setPasteContent(e.target.value)}
                placeholder={t('editDocContentPlaceholder')}
                rows={10}
                disabled={savingPaste}
              />
            </div>
            <div className="flex justify-end">
              <Button onClick={savePaste} disabled={savingPaste}>
                {savingPaste && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t('saveDoc')}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="website" className="mt-4 space-y-3">
            <div className="space-y-2">
              <Label htmlFor="kb-website-url">{t('websiteUrlLabel')}</Label>
              <Input
                id="kb-website-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t('websiteUrlPlaceholder')}
                disabled={scanning || importing}
              />
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex gap-1">
                <Button
                  type="button"
                  variant={mode === 'single' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setMode('single')}
                  disabled={scanning || importing}
                >
                  {t('modeSingle')}
                </Button>
                <Button
                  type="button"
                  variant={mode === 'crawl' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setMode('crawl')}
                  disabled={scanning || importing}
                >
                  {t('modeCrawl')}
                </Button>
              </div>
              {mode === 'crawl' && (
                <div className="flex items-center gap-2">
                  <Label htmlFor="kb-max-pages">{t('maxPagesLabel')}</Label>
                  <Input
                    id="kb-max-pages"
                    type="number"
                    min={1}
                    max={25}
                    value={maxPages}
                    onChange={(e) => setMaxPages(e.target.value)}
                    className="w-20"
                    disabled={scanning || importing}
                  />
                </div>
              )}
              <Button onClick={runScan} disabled={scanning || importing || !url.trim()} className="ml-auto">
                {scanning ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Globe className="mr-2 h-4 w-4" />
                )}
                {scanning ? t('scanning') : t('scanButton')}
              </Button>
            </div>

            {scanPages && !webResults && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium text-foreground">{t('scanPreviewTitle')}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setSelectedUrls(
                        new Set(scanPages.filter((p) => p.status === 'ok').map((p) => p.url)),
                      )
                    }
                  >
                    {t('selectAll')}
                  </Button>
                </div>
                <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border">
                  {scanPages.map((page) => (
                    <li key={page.url} className="flex items-start gap-2 px-3 py-2">
                      <Checkbox
                        checked={selectedUrls.has(page.url)}
                        disabled={page.status !== 'ok'}
                        onCheckedChange={(checked) => toggleUrl(page.url, checked === true)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm text-foreground">
                          {page.title ?? page.url}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">{page.url}</p>
                        {page.status !== 'ok' && page.reason && (
                          <p className="text-xs text-muted-foreground">{reasonText(page.reason)}</p>
                        )}
                      </div>
                      <Badge
                        variant={page.status === 'ok' ? 'secondary' : 'destructive'}
                        className="shrink-0"
                      >
                        {statusLabel(page.status)}
                      </Badge>
                      <span className="w-16 shrink-0 text-right text-xs text-muted-foreground">
                        {page.charCount !== null ? t('charsCount', { count: page.charCount }) : ''}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end">
                  <Button onClick={runImport} disabled={importing || selectedUrls.size === 0}>
                    {importing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {importing ? t('importing') : t('importButton')}
                  </Button>
                </div>
              </div>
            )}

            {webResults && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-foreground">{t('importDone', summarize(webResults))}</p>
                {resultsList(webResults)}
              </div>
            )}
          </TabsContent>

          <TabsContent value="upload" className="mt-4 space-y-3">
            <p className="text-sm text-muted-foreground">{t('uploadHint')}</p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.markdown,text/markdown"
              multiple
              className="hidden"
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            />
            <Button
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
            >
              <Upload className="mr-2 h-4 w-4" /> {t('tabUpload')}
            </Button>
            {files.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">{t('filesSelected', { count: files.length })}</p>
                <ul className="divide-y divide-border rounded-md border border-border">
                  {files.map((f) => (
                    <li key={f.name} className="truncate px-3 py-1.5 text-sm text-foreground">
                      {f.name}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!uploadResults && (
              <div className="flex justify-end">
                <Button onClick={runUpload} disabled={uploading || files.length === 0}>
                  {uploading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {uploading ? t('uploading') : t('uploadButton')}
                </Button>
              </div>
            )}
            {uploadResults && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-foreground">{t('importDone', summarize(uploadResults))}</p>
                {resultsList(uploadResults)}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
