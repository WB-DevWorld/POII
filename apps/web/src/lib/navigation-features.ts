// The menu's pages of features beyond release one (ADR-0027), as plain data. Only the server part of the menu
// (components/Nav.tsx) and tests import this file, so its words reach a page's script only for a person offered them.
import type { FeatureNavItem } from './navigation';

/** Team admin (ADR-0016 Amendment 1): `manage_roles` (the owner, an admin), which /v1/me offers only while it is on. */
export const teamNav: FeatureNavItem = {
  href: '/settings/team', label: 'Team admin', short: 'Team', icon: 'people', needs: 'manage_roles', testId: 'nav-team', after: 'people',
};

/**
 * Work apps (ADR-0027): the apps POII reads from. As Assistants: only who may manage them (`manage_work_apps`, the
 * owner), which /v1/me offers only while the feature is on.
 */
export const workAppsNav: FeatureNavItem = {
  href: '/settings/connector-apps', label: 'Work apps', short: 'Work apps', icon: 'connector', needs: 'manage_work_apps', testId: 'nav-work-apps', after: 'connector',
};

/** The audit log (ADR-0016 §4): `view_audit` (the owner), which /v1/me offers only while POII_AUDIT_LOG_ENABLED=true. */
export const auditNav: FeatureNavItem = {
  href: '/settings/audit', label: 'Audit log', short: 'Audit', icon: 'clock', needs: 'view_audit', testId: 'nav-audit', after: 'end',
};

/** In menu order. */
export const FEATURE_NAV: readonly FeatureNavItem[] = [teamNav, workAppsNav, auditNav];
