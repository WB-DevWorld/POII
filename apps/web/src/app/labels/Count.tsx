import s from './labels.module.css';

/** How many a heading's list holds, as the New look's quiet count pill. Its words stay "Name · 3" for a screen reader. */
export function Count({ n }: { n: number }) {
  return (
    <>
      <span className="visually-hidden"> · </span>
      <span className={s.pill}>{n}</span>
    </>
  );
}
