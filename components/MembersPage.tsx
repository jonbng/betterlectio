import { useState, useEffect, useCallback, useMemo } from 'react';
import { PersonCard } from './PersonCard';
import {
  getStarredPeople,
  toggleStarred,
  isPersonStarred,
  getScheduleUrl,
  addRecentPerson,
  type StarredPerson,
} from '../lib/findskema-storage';
import { getSettings } from '../lib/settings-storage';
import { parseMembersFromDocument, type Member } from '../lib/members-fetch';
import { useSchoolStudents } from '@/lib/supabase/student-lookup';
import { useTranslation } from '@/lib/i18n';
import { Pencil } from 'lucide-react';
import { parseLectioNavigation } from '@/lib/lectio-navigation';
import { isSidebarNavigation, membersPageSubTabs } from '@/lib/lectio-subtabs';
import { cn } from '@/lib/utils';

interface MembersPageProps {
  schoolId: string;
  members: Member[];
  editGroupUrl?: string | null;
}

export function MembersPage({ schoolId, members, editGroupUrl }: MembersPageProps) {
  const { t } = useTranslation();
  const [, setStarred] = useState<StarredPerson[]>([]);
  const pinningEnabled = getSettings().data?.starredPeople ?? false;
  const { studentsMap } = useSchoolStudents(schoolId);
  // Lectio's own tabs for this hold/group/class (Aktiviteter, Studieplan,
  // Dokumenter, …). The top-bar layout already shows the row itself.
  const tabs = useMemo(
    () => (isSidebarNavigation() ? membersPageSubTabs(parseLectioNavigation(document).primaryItems) : []),
    [],
  );

  // Load starred from localStorage
  useEffect(() => {
    setStarred(getStarredPeople());
  }, []);

  // Sort members: teachers first, then students
  const sortedMembers = [...members].sort((a, b) => {
    if (a.type === 'T' && b.type !== 'T') return -1;
    if (a.type !== 'T' && b.type === 'T') return 1;
    return 0;
  });

  // Handle starring
  const handleStarToggle = useCallback((id: string) => {
    const member = members.find(m => m.id === id);
    if (member) {
      const fullName = `${member.firstName} ${member.lastName}`.trim();
      toggleStarred({
        id,
        name: fullName,
        classCode: member.classCode,
        type: member.type,
      });
      setStarred(getStarredPeople());
    }
  }, [members]);

  // Handle card click (add to recents)
  const handleCardClick = useCallback((member: Member) => {
    const fullName = `${member.firstName} ${member.lastName}`.trim();
    addRecentPerson({
      id: member.id,
      name: fullName,
      classCode: member.classCode,
      type: member.type,
      url: getScheduleUrl(member.id, schoolId),
    });
  }, [schoolId]);

  return (
    <div className="flex flex-col gap-4">
      {(tabs.length > 0 || editGroupUrl) && (
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-border">
          {tabs.length > 0 ? (
            <nav aria-label={t('membersPage.tabsLabel')} className="-mb-px flex min-w-0 flex-1 gap-1 overflow-x-auto">
              {tabs.map((tab) => (
                <a
                  key={tab.href}
                  href={tab.href}
                  aria-current={tab.active ? 'page' : undefined}
                  className={cn(
                    'whitespace-nowrap rounded-t-md border-b-2 px-3 py-2 text-sm font-medium no-underline transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    tab.active
                      ? 'border-primary text-foreground'
                      : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground',
                  )}
                >
                  {tab.label}
                </a>
              ))}
            </nav>
          ) : <span />}
          {editGroupUrl && (
            <a
              href={editGroupUrl}
              className="mb-2 inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3.5 text-sm font-medium text-foreground no-underline shadow-sm transition-[background-color,border-color,transform] duration-150 hover:border-primary/30 hover:bg-accent active:scale-[0.96]"
            >
              <Pencil className="size-4" strokeWidth={2} aria-hidden="true" />
              {t('membersPage.editGroup')}
            </a>
          )}
        </div>
      )}
      <div className="findskema-card-grid">
        {sortedMembers.map((member) => {
          const fullName = `${member.firstName} ${member.lastName}`.trim();
          return (
            <PersonCard
              key={member.id}
              id={member.id}
              name={fullName}
              classCode={member.classCode}
              type={member.type}
              href={getScheduleUrl(member.id, schoolId)}
              isStarred={isPersonStarred(member.id)}
              onStarToggle={handleStarToggle}
              showPinButton={pinningEnabled}
              onClick={() => handleCardClick(member)}
              schoolId={schoolId}
              studentsMap={studentsMap}
            />
          );
        })}
      </div>
    </div>
  );
}

/**
 * Parse members from the Lectio members table (withpics format).
 * Columns: Foto, Type, ID, Fornavn, Efternavn
 */
export function parseMembersFromDOM(): Member[] {
  return parseMembersFromDocument(document);
}
