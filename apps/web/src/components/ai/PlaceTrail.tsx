// Where you are, on the pages of "Check before it is sent" and "What was sent" for a file (as components/Crumbs, the
// same markup and look), for a trail that ends with what is done there ("Find decisions in this file"): the last place is
// plain words, and a place may carry words only read out or a test id.
import type { ReactNode } from 'react';
import { Icon } from '@/components/Icon';

export type Place = { words: ReactNode; href?: string; testId?: string };

export function PlaceTrail({ places }: { places: Place[] }) {
  return (
    <nav aria-label="Where you are" className="crumbs">
      <ol>
        {places.map((place, i) => (
          <li key={i}>
            {i > 0 ? <Icon name="right" /> : null}
            {place.href ? <a href={place.href} data-testid={place.testId}>{place.words}</a> : <span data-testid={place.testId}>{place.words}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
