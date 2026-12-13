// Pure model for Beskeder message templates. Kept free of storage imports so
// the settings schema (lib/settings-storage.ts) can use the sanitizer.

export interface MessageTemplate {
  id: string;
  /** Short label in the menu, e.g. "Syg i dag". */
  name: string;
  /** Lectio BBCode, as the composer produces it. */
  body: string;
  /** Used for a new message when its subject field is still empty. */
  subject?: string;
  updatedAt: number;
}

/**
 * The synced `beskeder` settings section. `null` means "absent from the
 * stored blob" (written by a version without templates), which is different
 * from an empty list the student chose; see lib/message-templates.ts.
 */
export interface BeskederSettings {
  templates: MessageTemplate[];
}

export const TEMPLATE_LIMITS = {
  count: 20,
  name: 60,
  body: 2000,
  subject: 100,
} as const;

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** Any input → a valid, de-duplicated, capped template list. Never throws. */
export function sanitizeTemplates(input: unknown): MessageTemplate[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: MessageTemplate[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const value = raw as Record<string, unknown>;
    const id = clip(value.id, 40);
    const name = clip(value.name, TEMPLATE_LIMITS.name).trim();
    const body = clip(value.body, TEMPLATE_LIMITS.body);
    if (!id || seen.has(id) || !name || !body.trim()) continue;
    seen.add(id);
    const subject = clip(value.subject, TEMPLATE_LIMITS.subject).trim();
    const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0;
    out.push({ id, name, body, ...(subject ? { subject } : {}), updatedAt });
    if (out.length >= TEMPLATE_LIMITS.count) break;
  }
  return out;
}

export function sanitizeBeskederSettings(input: unknown): BeskederSettings | null {
  if (!input || typeof input !== 'object') return null;
  return { templates: sanitizeTemplates((input as Record<string, unknown>).templates) };
}

/** A first-line name for a template saved from the composer. */
export function suggestTemplateName(bodyBBCode: string, subject = ''): string {
  if (subject.trim()) return subject.trim().slice(0, TEMPLATE_LIMITS.name);
  const text = bodyBBCode
    .replace(/\[\/?[a-z*]+(?:=[^\]]*)?\]/gi, ' ')
    .split(/\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .find(Boolean) ?? '';
  return text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text;
}

/** Body after inserting a template: appended on its own paragraph. */
export function insertTemplateBody(current: string, template: Pick<MessageTemplate, 'body'>): string {
  const before = current.replace(/\s+$/, '');
  return before ? `${before}\n\n${template.body}` : template.body;
}
