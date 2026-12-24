// "To which model … Change" (the New look, steps 3 to 5: the tiers menu of "Check before it is sent"). A quiet button
// opens a native popover: a plain GET form of radio buttons, one per model of each provider, so the choice works
// without JavaScript, and a browser without popovers draws the form in place. "Use this model" loads the page again
// with `model=<provider>:<tier>`; the page prepares a new preview for it (nothing is sent).
//
// The message box's model choice (M1 of the New look crosscheck) is the same radio popover. Once both are on main,
// the two should share one component.
import styles from './ai.module.css';

export type ModelOption = {
  /** `<provider>:<tier>`, as the page reads it back (logic.ts, modelChoiceOf). */
  value: string;
  /** The tier in words, then the model, "Standard · claude-…". */
  name: string;
  /** "the usual for finding decisions", "about 25% of the cost", "not set up", …; empty for none. */
  note: string;
  disabled: boolean;
  checked: boolean;
};

export type ModelGroup = { provider: string; label: string; options: ModelOption[] };

type Props = {
  /** The id of the popover, which the button names. */
  id: string;
  /** The page the form loads again, and the names it keeps (the mode, the part). */
  action: string;
  keep: Record<string, string | number | undefined>;
  groups: ModelGroup[];
};

export function ModelChange({ id, action, keep, groups }: Props) {
  const titleId = `${id}-title`;
  return (
    <>
      <button type="button" className="secondary compact" popoverTarget={id} data-testid="ai-model-change">
        Change<span className="visually-hidden"> the model</span>
      </button>
      <form id={id} popover="auto" method="get" action={action} className={styles.menu} aria-labelledby={titleId} data-testid="ai-model-menu">
        {Object.entries(keep).map(([name, value]) =>
          value === undefined || value === '' ? null : <input key={name} type="hidden" name={name} value={String(value)} />,
        )}
        <p id={titleId} className={styles.menuTitle}>
          Choose the model
        </p>
        {groups.map(group => (
          <fieldset key={group.provider} className={styles.menuGroup}>
            <legend>{group.label}</legend>
            {group.options.map(option => (
              <label key={option.value} className={styles.menuItem}>
                <input type="radio" name="model" value={option.value} defaultChecked={option.checked} disabled={option.disabled} />
                <span>
                  {option.name}
                  {option.note ? <span className="hint">{option.note}</span> : null}
                </span>
              </label>
            ))}
          </fieldset>
        ))}
        <div className={styles.menuActions}>
          <button type="submit">Use this model</button>
          <button type="button" className="secondary" popoverTarget={id} popoverTargetAction="hide">
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}
