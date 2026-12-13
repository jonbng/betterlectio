// Beskeder message templates: stored in the synced settings blob
// (`beskeder.templates`, see lib/settings-storage.ts) with a local mirror.
//
// Why the mirror: an older extension version on another device parses the
// blob with a schema that does not know `beskeder` and pushes it back
// without it. That shows up here as `beskeder === null` (absent), never as an
// empty list, so we restore from the mirror instead of losing the templates.
// An empty list the student chose is `{ templates: [] }` and is respected.

import { useEffect, useState } from 'preact/hooks';
import { getSettings, saveSettings } from '@/lib/settings-storage';
import { sanitizeTemplates, TEMPLATE_LIMITS, type MessageTemplate } from '@/lib/message-templates-schema';

export type { MessageTemplate } from '@/lib/message-templates-schema';

const MIRROR_KEY = 'bl-message-templates-v1';
export const TEMPLATES_CHANGED_EVENT = 'betterlectio:messageTemplatesChanged';

function readMirror(): MessageTemplate[] {
  try {
    return sanitizeTemplates(JSON.parse(localStorage.getItem(MIRROR_KEY) || '[]'));
  } catch {
    return [];
  }
}

function writeMirror(templates: MessageTemplate[]): void {
  try {
    localStorage.setItem(MIRROR_KEY, JSON.stringify(templates));
  } catch { /* quota: the synced copy still has them */ }
}

export function getMessageTemplates(): MessageTemplate[] {
  const section = getSettings().beskeder;
  if (section) {
    writeMirror(section.templates);
    return section.templates;
  }
  const mirror = readMirror();
  if (mirror.length > 0) saveMessageTemplates(mirror, { silent: true });
  return mirror;
}

export function saveMessageTemplates(templates: MessageTemplate[], options: { silent?: boolean } = {}): MessageTemplate[] {
  const clean = sanitizeTemplates(templates);
  const settings = getSettings();
  saveSettings({ ...settings, beskeder: { templates: clean } });
  writeMirror(clean);
  if (!options.silent) {
    try {
      window.dispatchEvent(new CustomEvent(TEMPLATES_CHANGED_EVENT));
    } catch { /* non-browser */ }
  }
  return clean;
}

function newId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Adds a template (newest first). Returns null when the body is empty or the list is full. */
export function addMessageTemplate(input: { name: string; body: string; subject?: string }): MessageTemplate | null {
  const current = getMessageTemplates();
  if (current.length >= TEMPLATE_LIMITS.count || !input.body.trim() || !input.name.trim()) return null;
  const template: MessageTemplate = {
    id: newId(),
    name: input.name.trim().slice(0, TEMPLATE_LIMITS.name),
    body: input.body.slice(0, TEMPLATE_LIMITS.body),
    ...(input.subject?.trim() ? { subject: input.subject.trim().slice(0, TEMPLATE_LIMITS.subject) } : {}),
    updatedAt: Date.now(),
  };
  saveMessageTemplates([template, ...current]);
  return template;
}

export function deleteMessageTemplate(id: string): MessageTemplate | null {
  const current = getMessageTemplates();
  const removed = current.find((template) => template.id === id) ?? null;
  if (removed) saveMessageTemplates(current.filter((template) => template.id !== id));
  return removed;
}

/** Put a just-deleted template back where it was (undo). */
export function restoreMessageTemplate(template: MessageTemplate, index: number): void {
  const current = getMessageTemplates().filter((item) => item.id !== template.id);
  current.splice(Math.max(0, Math.min(index, current.length)), 0, template);
  saveMessageTemplates(current);
}

/** Live template list; follows edits in other components and cloud hydration. */
export function useMessageTemplates(): MessageTemplate[] {
  const [templates, setTemplates] = useState<MessageTemplate[]>(() => getMessageTemplates());
  useEffect(() => {
    const refresh = () => setTemplates(getMessageTemplates());
    window.addEventListener(TEMPLATES_CHANGED_EVENT, refresh);
    window.addEventListener('betterlectio:settings-hydrated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(TEMPLATES_CHANGED_EVENT, refresh);
      window.removeEventListener('betterlectio:settings-hydrated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return templates;
}
