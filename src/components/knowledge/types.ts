export type KnowledgeSourceType =
  | 'paste'
  | 'web_page'
  | 'web_crawl'
  | 'markdown_upload'
  | null;

export interface KnowledgeDocSummary {
  id: string;
  title: string;
  source_type: KnowledgeSourceType;
  source_url: string | null;
  char_count: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeDocDetail extends KnowledgeDocSummary {
  content: string;
}

export interface ImportResultItem {
  url?: string;
  filename?: string;
  title?: string;
  status: 'imported' | 'updated' | 'skipped' | 'failed';
  reason?: string;
  id?: string;
  warning?: boolean;
}

export interface ScannedPageItem {
  url: string;
  title: string | null;
  charCount: number | null;
  status: 'ok' | 'empty' | 'failed' | 'skipped';
  reason?: string;
}
