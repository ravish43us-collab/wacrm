import type { SupabaseClient } from '@supabase/supabase-js'
import { ingestDocument, type IngestResult } from './knowledge'
import type { KbSourceType } from './kb-import'

// ============================================================
// Source-aware document writes for knowledge-base imports.
// Web documents carry a normalized source_url; the partial unique
// index on (account_id, source_url) (migration 071) makes a re-scan
// update the existing row instead of duplicating it. Paste/upload
// documents (no source_url) always insert fresh rows.
//
// Ingest behaviour mirrors the paste routes: the document is saved
// even if chunking/embedding fails. Callers surface `ingestError`
// as a warning alongside a successful save.
// ============================================================

export interface UpsertDocumentInput {
  title: string
  content: string
  sourceType: KbSourceType
  sourceUrl?: string | null
}

export interface UpsertDocumentResult {
  id: string
  created: boolean
  /** Set when indexing failed after the document was saved. */
  ingestError: unknown
  keywordOnly: boolean
}

export async function upsertKnowledgeDocument(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  embeddingsApiKey: string | null,
  input: UpsertDocumentInput,
): Promise<UpsertDocumentResult> {
  const sourceUrl = input.sourceUrl ?? null
  let existingId: string | null = null
  if (sourceUrl) {
    const { data, error } = await db
      .from('ai_knowledge_documents')
      .select('id')
      .eq('account_id', accountId)
      .eq('source_url', sourceUrl)
      .maybeSingle()
    if (error) throw error
    existingId = data?.id ?? null
  }

  let id: string
  let created: boolean
  if (existingId) {
    const { error } = await db
      .from('ai_knowledge_documents')
      .update({
        title: input.title,
        content: input.content,
        source_type: input.sourceType,
        source_url: sourceUrl,
      })
      .eq('account_id', accountId)
      .eq('id', existingId)
    if (error) throw error
    id = existingId
    created = false
  } else {
    const { data, error } = await db
      .from('ai_knowledge_documents')
      .insert({
        account_id: accountId,
        created_by: userId,
        title: input.title,
        content: input.content,
        source_type: input.sourceType,
        source_url: sourceUrl,
      })
      .select('id')
      .single()
    if (error || !data) throw error ?? new Error('insert returned no row')
    id = data.id
    created = true
  }

  let ingestError: unknown = null
  let keywordOnly = false
  try {
    const ingest: IngestResult = await ingestDocument(
      db,
      accountId,
      { embeddingsApiKey },
      id,
      input.content,
    )
    keywordOnly = ingest.keywordOnly
    if (ingest.keywordOnly) ingestError = ingest.embedError
  } catch (err) {
    ingestError = err
  }

  return { id, created, ingestError, keywordOnly }
}
