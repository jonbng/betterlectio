import { describe, expect, test } from 'bun:test';
import { insertTemplateBody, sanitizeBeskederSettings, sanitizeTemplates, suggestTemplateName, TEMPLATE_LIMITS } from './message-templates-schema';
import { FeatureSettingsSchema } from './settings-storage';

describe('message templates', () => {
  test('sanitize drops junk and duplicates, caps sizes and count', () => {
    const list = sanitizeTemplates([
      { id: 'a', name: ' Syg ', body: 'Jeg er syg i dag', updatedAt: 1 },
      { id: 'a', name: 'dupe', body: 'x' },
      { id: 'b', name: '', body: 'no name' },
      { id: 'c', name: 'Tom', body: '   ' },
      { id: 'd', name: 'Lang', body: 'x'.repeat(5000), subject: 'Emne', updatedAt: 'nope' },
      'junk',
    ]);
    expect(list.map((t) => t.id)).toEqual(['a', 'd']);
    expect(list[0].name).toBe('Syg');
    expect(list[1].body).toHaveLength(TEMPLATE_LIMITS.body);
    expect(list[1]).toMatchObject({ subject: 'Emne', updatedAt: 0 });
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, name: 'n', body: 'b' }));
    expect(sanitizeTemplates(many)).toHaveLength(TEMPLATE_LIMITS.count);
    expect(sanitizeTemplates('nope')).toEqual([]);
  });

  test('settings section: absent (older version) is null, chosen empty list is kept', () => {
    expect(sanitizeBeskederSettings(undefined)).toBeNull();
    expect(sanitizeBeskederSettings({ templates: [] })).toEqual({ templates: [] });
    expect(FeatureSettingsSchema.parse({}).beskeder).toBeNull();
    const parsed = FeatureSettingsSchema.parse({ beskeder: { templates: [{ id: 'a', name: 'n', body: 'b', updatedAt: 1 }] } });
    expect(parsed.beskeder?.templates).toHaveLength(1);
    // A malformed synced value never fails the whole settings parse.
    expect(FeatureSettingsSchema.safeParse({ beskeder: 'garbage' }).success).toBe(true);
  });

  test('suggested name and insertion', () => {
    expect(suggestTemplateName('[b]Kære Hanne[/b]\nJeg er syg i dag')).toBe('Kære Hanne');
    expect(suggestTemplateName('body', ' Sygemelding ')).toBe('Sygemelding');
    expect(insertTemplateBody('', { body: 'Hej' })).toBe('Hej');
    expect(insertTemplateBody('Kære lærer\n  ', { body: 'Jeg er syg' })).toBe('Kære lærer\n\nJeg er syg');
  });
});
