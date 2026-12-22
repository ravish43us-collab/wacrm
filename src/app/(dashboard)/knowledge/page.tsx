'use client';

import { useTranslations } from 'next-intl';
import { BookOpen } from 'lucide-react';
import { KnowledgeBase } from '@/components/knowledge/knowledge-base';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';

export default function KnowledgePage() {
  const t = useTranslations('Settings.aiKnowledge');
  const { accountRole } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;

  return (
    <div>
      <div className="flex items-center gap-2">
        <BookOpen className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('pageTitle')}</h1>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{t('pageDescription')}</p>
      <KnowledgeBase canEdit={canEdit} />
    </div>
  );
}
