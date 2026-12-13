import { ReactNode } from 'preact/compat';

interface SettingsSectionProps {
  title: string;
  description?: string;
  children: ReactNode;
  /** Registry id (lib/settings-registry.ts) when the whole section is one searchable setting. */
  settingId?: string;
}

export function SettingsSection({ title, description, children, settingId }: SettingsSectionProps) {
  return (
    <div className="space-y-3" data-setting-id={settingId}>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {description && (
          <p className="text-sm text-muted-foreground mt-0.5">{description}</p>
        )}
      </div>
      <div className="rounded-lg border bg-card divide-y divide-border">
        {children}
      </div>
    </div>
  );
}
