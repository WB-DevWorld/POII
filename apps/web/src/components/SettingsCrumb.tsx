import { SETTINGS_CRUMB } from '@/lib/settings-page';

/**
 * The way back to Settings on each page it gathers (owner decision 18): AI spending, People, Assistants, Backup and
 * Tokens keep their own addresses and menu items, and each opens with this crumb.
 */
export function SettingsCrumb() {
  return (
    <p className="crumbs" data-testid="settings-crumb">
      <a href={SETTINGS_CRUMB.href}>{SETTINGS_CRUMB.label}</a>
    </p>
  );
}
