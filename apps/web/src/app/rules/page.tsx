import type { Metadata } from 'next';
import type { FolderView, ImportBatchView, LabelView, RuleView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { meTry } from '@/lib/me';
import { foldersAndProjects } from '@/lib/folders';
import { apiTry, query } from '@/lib/api';
import { folderChoices, idOrUndefined, pathText } from '@/lib/files';
import { formatDay } from '@/lib/format';
import {
  LABEL_CHOICES, actionParts, labelChoicesPath, andList, appliedItems, conditionParts, exportProjectText, knownExportProjects, topicChoices, type Part, type RuleNames,
} from '@/lib/labelling';
import { codeTitle, labelKindTerms, labelOf, ruleActionTerms, ruleConditionTerms, sourceKindTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { createRuleAction, removeRuleAction, runRuleAction, toggleRuleAction, undoRuleAction } from './actions';
import s from './rules.module.css';

// Rules (ADR-0015 §6): each rule's condition and action in plain words and what it did that still stands; a form to
// make one, with pickers for the project or folder and the label; run again, turn off or on, undo and delete. Undo and
// delete ask first (`?undo=<id>`, `?remove=<id>`), saying exactly what is taken out and what stays. Rendered on the
// server from the address; works without JavaScript.
//
// By the rules of ADR-0023 §6: one sentence says what the page is for; the one main action is "New rule", which leads to
// the form; each rule leads with its name, then what it does in words, its state as a tag after; an empty page says
// what to do first.

export const metadata: Metadata = { title: 'Rules' };

/** Phrases joined in plain words, each keeping its code (ADR-0014: the word for people, the code alongside). */
function Phrases({ parts, terms }: { parts: Part[]; terms: Record<string, { label: string; meaning: string }> }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={p.code}>
          {i === 0 ? '' : i === parts.length - 1 ? ' and ' : ', '}
          <span data-code={p.code} title={codeTitle(terms, p.code)}>
            {p.text}
          </span>
        </span>
      ))}
    </>
  );
}

export default async function RulesPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const undoId = idOrUndefined(first(sp.undo));
  const removeId = idOrUndefined(first(sp.remove));
  // "Find a label" for the new rule: the list offers the most used; words narrow it to the labels they name.
  const labelq = (first(sp.labelq) ?? '').trim().slice(0, 200);

  const [rulesResult, places, labelsResult, meResult, batchesResult] = await Promise.all([
    apiTry<RuleView[]>('/v1/rules'),
    // Every folder of the projects in use and the projects, in one call (project API rules: no call per project).
    foldersAndProjects(),
    // With the labels the rules add (archived or merged ones too), so they are named without a second call.
    apiTry<LabelView[]>(labelChoicesPath(labelq || undefined, 'ancestors,rules')),
    meTry(),
    apiTry<ImportBatchView[]>('/v1/import-batches'),
  ]);
  const rules = rulesResult.ok ? rulesResult.data : [];
  const projectsResult = places.projects;
  const foldersResult = places.folders;
  const projects = projectsResult.ok ? projectsResult.data : [];
  const allLabels = labelsResult.ok ? labelsResult.data : [];
  // What a new rule can add: not the archived or merged labels that come along because a rule names them.
  const labels = allLabels.filter(l => !l.archivedAt && !l.mergedIntoLabelId);
  const canConfirm = meResult.ok ? meResult.data.capabilities.canConfirm : true;
  const allFolders = foldersResult.ok ? foldersResult.data : new Map<string, FolderView[]>();
  const foldersOf = new Map<string, FolderView[]>(projects.map(p => [p.id, allFolders.get(p.id) ?? []]));
  // Rules may name a label that is archived or merged now, or a project that is archived: look those up by id.
  const missingLabels = [...new Set(rules.map(r => r.action.labelId).filter((v): v is string => !!v && !allLabels.some(l => l.id === v)))];
  const extraResult = missingLabels.length ? await apiTry<LabelView[]>(`/v1/labels${query({ ids: missingLabels.slice(0, 200).join(',') })}`) : null;
  const extraLabels = extraResult?.ok ? extraResult.data : [];
  const names: RuleNames = { projects, folders: [...foldersOf.values()].flat(), labels: [...allLabels, ...extraLabels] };
  const topics = topicChoices(labels);

  return (
    <section className={s.page}>
      <header className={s.head}>
        <div className={s.headWords}>
          <h1>Rules</h1>
          <p className="lede" data-testid="page-purpose">
            A rule files sources and labels them for you: at once for every source it matches, and then for every new one.
          </p>
        </div>
        {canConfirm ? (
          <p className={s.headActions}>
            <a className="button" href="#new-rule" data-testid="main-action">
              New rule
            </a>
          </p>
        ) : null}
        {!canConfirm ? (
          <p className={`notice warn ${s.whole}`} role="status">
            Rules are the owner’s: only a person with authority creates, changes, runs or undoes one.
          </p>
        ) : null}
      </header>
      <PageNotice notice={sp.notice} />
      {!rulesResult.ok ? <ProblemNotice problem={rulesResult.problem} title="The rules could not be shown." /> : null}

      {rules.length ? (
        <ol className={s.rules} data-testid="rules">
          {rules.map(rule => (
            <RuleItem key={rule.id} rule={rule} names={names} canConfirm={canConfirm} undo={undoId === rule.id} remove={removeId === rule.id} />
          ))}
        </ol>
      ) : rulesResult.ok ? (
        <p className={s.empty} data-testid="rules-empty">
          No rules yet. {canConfirm ? 'Make one below' : 'A person with authority can make one'}: for example, file every conversation with
          “invoice” in its title in your Bills project and add the tag “bills”.
        </p>
      ) : null}
      <p className={`${s.hint} ${s.note}`}>
        What a rule did is marked “by rule”, and undoing a rule takes out exactly that. A rule never changes a source or its records.
      </p>

      {canConfirm ? (
        <section className={s.create} id="new-rule" aria-labelledby="new-rule-title" data-testid="new-rule">
          <h2 id="new-rule-title" className={s.createTitle}>
            New rule
          </h2>
          {!projectsResult.ok ? <ProblemNotice problem={projectsResult.problem} title="The projects could not be shown." /> : null}
          {!labelsResult.ok ? <ProblemNotice problem={labelsResult.problem} title="The labels could not be shown." /> : null}
          {allLabels.length >= LABEL_CHOICES || labelq ? (
            <form method="get" action="/rules#new-rule" className={s.form} role="search" aria-label="Find a label for the rule" data-testid="rule-label-find">
              <label htmlFor="rule-labelq">Find a label for the rule</label>
              <input id="rule-labelq" name="labelq" defaultValue={labelq} maxLength={200} autoComplete="off" aria-describedby="rule-labelq-hint" />
              <button type="submit" className="secondary">Find</button>
              <p id="rule-labelq-hint" className={s.hint}>
                {labelq
                  ? `The label list below shows those matching “${labelq}”. `
                  : `The label list below shows the ${LABEL_CHOICES} most used. `}
                {labelq ? <a href="/rules#new-rule">Show the most used</a> : 'Type words of another label to find it.'}
              </p>
            </form>
          ) : null}
          <ActionForm action={createRuleAction} aria-label="New rule" className={s.form}>
            <label htmlFor="rule-name">Name</label>
            <input id="rule-name" name="name" required maxLength={200} autoComplete="off" placeholder="Invoices to Bills" />

            <fieldset className={s.fieldset}>
              <legend>When a source matches (every part you fill in must hold)</legend>
              <div className="inline-fields">
                <div>
                  <label htmlFor="rule-title">{ruleConditionTerms.titleContains.label}</label>
                  <input id="rule-title" name="titleContains" maxLength={200} autoComplete="off" aria-describedby="rule-title-hint" />
                  <p id="rule-title-hint" className={s.hint}>Ignoring capitals.</p>
                </div>
                <div>
                  <label htmlFor="rule-kind">{ruleConditionTerms.sourceKind.label}</label>
                  <select id="rule-kind" name="sourceKind" defaultValue="">
                    <option value="">Any way</option>
                    {(['paste', 'upload', 'import'] as const).map(k => (
                      <option key={k} value={k}>
                        {labelOf(sourceKindTerms, k)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {(() => {
                // Export projects POII knows of, from the import library and from projects that stand for one.
                const known = knownExportProjects(batchesResult.ok ? batchesResult.data : [], projectsResult.ok ? projectsResult.data : []);
                return (
                  <>
                    <div>
                      <label htmlFor="rule-export-project">{ruleConditionTerms.exportProject.label}</label>
                      <select id="rule-export-project" name="exportProject" defaultValue="" data-testid="rule-export-project">
                        <option value="">Any, or none</option>
                        {known.map(p => (
                          <option key={p.value} value={p.value}>
                            {exportProjectText(p)}
                          </option>
                        ))}
                      </select>
                      {known.length ? null : (
                        <p className={s.hint}>No export project is known yet. They appear here once an export with projects is read in the import library.</p>
                      )}
                    </div>
                    <details className={s.typed}>
                      <summary className="fold">An export project that is not listed</summary>
                      <div className="inline-fields">
                        <div>
                          <label htmlFor="rule-provider">From</label>
                          <select id="rule-provider" name="exportProvider" defaultValue="">
                            <option value="">Choose</option>
                            <option value="chatgpt">ChatGPT</option>
                            <option value="claude">Claude</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="rule-export-id">Export project id</label>
                          <input id="rule-export-id" name="exportProjectId" maxLength={200} autoComplete="off" aria-describedby="rule-export-hint" />
                          <p id="rule-export-hint" className={s.hint}>As the import library shows it, for example g-p-… for ChatGPT.</p>
                        </div>
                      </div>
                    </details>
                  </>
                );
              })()}
            </fieldset>

            <fieldset className={s.fieldset}>
              <legend>Then (one or both)</legend>
              <div className="inline-fields">
                <div>
                  <label htmlFor="rule-target">File it in</label>
                  <select id="rule-target" name="target" defaultValue="">
                    <option value="">Nowhere</option>
                    {projects.map(p => (
                      <optgroup key={p.id} label={p.name}>
                        <option value={`project:${p.id}`}>{p.name}</option>
                        {folderChoices(foldersOf.get(p.id) ?? []).map(c => (
                          <option key={c.folder.id} value={`folder:${c.folder.id}`}>
                            {pathText([p.name, ...c.path])}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {projects.length ? null : (
                    <p className={s.hint}>
                      No projects yet: make one in <a href="/files">Files and folders</a>.
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="rule-label">{ruleActionTerms.labelId.label}</label>
                  <select id="rule-label" name="labelId" defaultValue="">
                    <option value="">No label</option>
                    {topics.length ? (
                      <optgroup label={labelOf(labelKindTerms, 'topic')}>
                        {topics.map(t => (
                          <option key={t.label.id} value={t.label.id}>
                            {t.path.join(' › ')}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {(['tag', 'mention'] as const).map(kind => {
                      const group = labels.filter(l => l.kind === kind);
                      return group.length ? (
                        <optgroup key={kind} label={labelOf(labelKindTerms, kind)}>
                          {group.map(l => (
                            <option key={l.id} value={l.id}>
                              {l.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : null;
                    })}
                  </select>
                  <p className={s.hint}>
                    Labels are in <a href="/labels">Topics and tags</a>.
                  </p>
                </div>
              </div>
            </fieldset>
            <p className={`${s.hint} ${s.before}`}>The rule applies at once to every source it matches, then to each new source; never to a duplicate or a restore.</p>
            <SubmitButton>Create and apply the rule</SubmitButton>
          </ActionForm>
        </section>
      ) : null}
    </section>
  );
}

type ItemProps = { rule: RuleView; names: RuleNames; canConfirm: boolean; undo: boolean; remove: boolean };

function RuleItem({ rule, names, canConfirm, undo, remove }: ItemProps) {
  const when = conditionParts(rule.condition, names.projects);
  const then = actionParts(rule.action, names);
  const standing = appliedItems(rule.applied);
  return (
    <li id={`rule-${rule.id}`} className={s.rule} data-testid="rule" data-rule={rule.id} data-enabled={rule.enabled ? 'true' : 'false'}>
      <div className={s.ruleHead}>
        <h2 className={s.ruleName}>{rule.name}</h2>
        <span className={`tag ${rule.enabled ? 'ok' : ''}`} data-testid="rule-state">
          {rule.enabled ? 'On' : 'Off'}
        </span>
      </div>
      <dl className={s.facts}>
        <div className={s.fact}>
          <dt>When</dt>
          <dd data-testid="rule-when">
            <Phrases parts={when} terms={ruleConditionTerms} />
          </dd>
        </div>
        <div className={s.fact}>
          <dt>Then</dt>
          <dd data-testid="rule-then">
            <Phrases parts={then} terms={ruleActionTerms} />
          </dd>
        </div>
        <div className={s.fact}>
          <dt>Still standing</dt>
          <dd className={s.quiet} data-testid="rule-applied">{standing.length ? `${andList(standing)}.` : 'Nothing it did stands now.'}</dd>
        </div>
        <div className={s.fact}>
          <dt>Last applied</dt>
          <dd className={s.quiet}>{rule.lastAppliedAt ? formatDay(rule.lastAppliedAt) : 'Never'}</dd>
        </div>
      </dl>

      {canConfirm ? (
        <div className={s.actions}>
          <ActionForm action={runRuleAction} className={s.inline} aria-label={`Run ${rule.name} again`}>
            <input type="hidden" name="ruleId" value={rule.id} />
            <SubmitButton className="secondary">Run again</SubmitButton>
          </ActionForm>
          <ActionForm action={toggleRuleAction} className={s.inline} aria-label={`Turn ${rule.name} ${rule.enabled ? 'off' : 'on'}`}>
            <input type="hidden" name="ruleId" value={rule.id} />
            <input type="hidden" name="enabled" value={rule.enabled ? 'false' : 'true'} />
            <SubmitButton className="secondary">{rule.enabled ? 'Turn off' : 'Turn on'}</SubmitButton>
          </ActionForm>
          <span className={s.ways}>
            <a className={s.linkButton} href={`/rules?undo=${rule.id}#confirm-${rule.id}`} data-testid="rule-undo">
              Undo…
            </a>
            <a className={s.linkButton} href={`/rules?remove=${rule.id}#confirm-${rule.id}`} data-testid="rule-remove">
              Delete…
            </a>
          </span>
        </div>
      ) : null}

      {canConfirm && (undo || remove) ? (
        <div id={`confirm-${rule.id}`} className={s.confirm} role="region" aria-labelledby={`confirm-title-${rule.id}`} data-testid="rule-confirm">
          <h3 id={`confirm-title-${rule.id}`} className={s.confirmTitle}>
            {undo ? `Undo “${rule.name}”?` : `Delete “${rule.name}”?`}
          </h3>
          {standing.length ? (
            <>
              <p className={s.confirmText}>{undo ? 'This takes out exactly what the rule did that still stands:' : 'It is undone first. That takes out exactly what it did that still stands:'}</p>
              <ul className={s.confirmList} data-testid="rule-confirm-out">
                {standing.map(item => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className={s.confirmText} data-testid="rule-confirm-out">Nothing it did still stands, so nothing is taken out.</p>
          )}
          <p className={s.confirmText} data-testid="rule-confirm-stays">
            What stays: everything a person filed, or took over from the rule; labels a person confirmed or rejected; the sources themselves and
            their records. A source left without a home project gets its earliest remaining project as home.
          </p>
          <p className={s.confirmText}>
            {undo ? 'The rule is turned off. You can run it again later.' : 'Then the rule is deleted for good.'}
          </p>
          <ActionForm action={undo ? undoRuleAction : removeRuleAction} className={s.confirmActions} aria-label={undo ? `Undo ${rule.name}` : `Delete ${rule.name}`}>
            <input type="hidden" name="ruleId" value={rule.id} />
            <SubmitButton className="danger">{undo ? 'Undo the rule' : 'Delete the rule'}</SubmitButton>
            <a className={s.linkButton} href={`/rules#rule-${rule.id}`}>
              Keep it as it is
            </a>
          </ActionForm>
        </div>
      ) : null}
    </li>
  );
}
