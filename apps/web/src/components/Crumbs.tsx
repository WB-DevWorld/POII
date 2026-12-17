// Where you are (ADR-0023 §3 "crumb"): the places above this page, as links, with a chevron between them. A nav
// landmark of its own; each link is a 44 px target (globals.css .crumbs). The words are the places' own labels, as
// the menu has them.
import { Icon } from './Icon';

export type Crumb = { href: string; label: string };

export function Crumbs({ trail, testId }: { trail: Crumb[]; testId?: string }) {
  return (
    <nav aria-label="Where you are" className="crumbs" data-testid={testId}>
      <ol>
        {trail.map((crumb, i) => (
          <li key={crumb.href}>
            {i > 0 ? <Icon name="right" /> : null}
            <a href={crumb.href}>{crumb.label}</a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
