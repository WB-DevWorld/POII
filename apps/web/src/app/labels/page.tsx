import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { MentionType, type LabelView, type RuleView, type SuggestionsResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { NewLabelGroups } from '@/components/Suggestions';
import { meTry } from '@/lib/me';
import { apiTry, query } from '@/lib/api';
import {
  LABEL_LIMIT, andList, broaderLine, labelsHref, narrowerIds, parseLabelsPlace, plural, topicChoices, topicTree, type LabelsPlace, type TopicNode,
} from '@/lib/labelling';
import { codeTitle, labelKindTerms, labelOf, mentionTypeTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { newLabelGroups, suggestionsApiPath, suggestionsHref } from '@/lib/suggestions';
import {
  archiveLabelAction, createLabelAction, mergeLabelAction, moveTopicAction, promoteTagAction, saveLabelAction,
} from './actions';
import { Count } from './Count';
import s from './labels.module.css';

// Topics and tags (ADR-0015 §6): the topic tree with its synonyms, the tags, and the mentions grouped by what they
// name. Create a label of each kind; change one (rename, synonyms, description, move a topic, make a tag a topic,
// merge, archive) in a panel that the address opens (`?change=<id>`); merging asks first, saying what moves. The
// filter (`?q=`) matches names and synonyms. New labels an AI suggested wait above the lists, grouped by name, to be
// created and confirmed or rejected together (ADR-0021 §10). Everything is rendered on the server from the address,
// so it works without JavaScript.
//
// By the rules of ADR-0023 §6: one sentence says what the page is for; the one main action is "New topic", which opens
// that form from the address (`?new=topic`); each row leads with the label's name; an empty panel says what to do first.

export const metadata: Metadata = { title: 'Topics and tags' };

const MENTION_TYPES = MentionType.options;

/** The new-label suggestions read for the groups at the top; the rest are on /suggestions. */
const NEW_LABELS_SHOWN = 500;

/** A small disclosure holding one form, so the page stays short until a tool is wanted. */
function Tool({ label, testId, children, open = false, id }: { label: string; testId: string; children: ReactNode; open?: boolean; id?: string }) {
  return (
    <details className={s.tool} data-testid={testId} open={open} id={id}>
      <summary>{label}</summary>
      <div className={s.toolBody}>{children}</div>
    </details>
  );
}

function counts(label: LabelView): string {
  const parts = [`on ${plural(label.assignmentCount, 'thing', 'things')}`];
  if (label.suggestionCount) parts.push(`${label.suggestionCount} suggested`);
  return parts.join(' · ');
}

/** One label in a list: its name (to its page), what it is on, its synonyms, and a way to change it. */
function Row({ label, place, under, children }: { label: LabelView; place: LabelsPlace; under?: string; children?: ReactNode }) {
  const changing = place.change === label.id;
  return (
    <li id={`label-${label.id}`} className={s.entry} data-testid="label-row" data-label={label.id}>
      <div className={s.row} data-current={changing ? '' : undefined}>
        <span className={s.rowText}>
          <a className={s.name} href={`/labels/${label.id}`} data-testid="label-name">
            {label.name}
          </a>
          {under ? <span className={s.meta}>Under {under}</span> : null}
          {label.synonyms.length ? (
            <span className={s.meta} data-testid="label-synonyms">
              Also: {label.synonyms.join(', ')}
            </span>
          ) : null}
          {label.archivedAt ? <span className="tag warn">Archived</span> : null}
        </span>
        <span className={s.count}>{counts(label)}</span>
        <a
          className={s.change}
          href={labelsHref({ ...place, change: label.id, into: undefined }, undefined, 'change')}
          aria-label={`Change ${label.name}`}
          aria-current={changing ? 'true' : undefined}
          data-testid="label-change"
        >
          Change
        </a>
      </div>
      {children}
    </li>
  );
}

function Branch({ nodes, place }: { nodes: TopicNode[]; place: LabelsPlace }) {
  if (!nodes.length) return null;
  return (
    <ul className={s.branch}>
      {nodes.map(node => (
        <Row key={node.label.id} label={node.label} place={place}>
          <Branch nodes={node.children} place={place} />
        </Row>
      ))}
    </ul>
  );
}

export default async function LabelsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const place = parseLabelsPlace(sp);
  // The page's main action, "New topic", opens the form it leads to (`?new=topic#new-topic`), without scripts.
  const addingTopic = first(sp.new) === 'topic';

  // All at once (owner's page budget: two rounds): the label being changed on its own (used only when it is not in the
  // lists: archived or merged) and the rules (only when merging) are read beside the lists rather than after them.
  const [allResult, matchResult, meResult, newResult, oneResult, rulesResult] = await Promise.all([
    apiTry<LabelView[]>(`/v1/labels${query({ limit: LABEL_LIMIT, archived: place.archived ? 'true' : undefined })}`),
    place.q ? apiTry<LabelView[]>(`/v1/labels${query({ q: place.q, limit: LABEL_LIMIT })}`) : null,
    meTry(),
    apiTry<SuggestionsResponse>(suggestionsApiPath({ kind: 'new_label', limit: NEW_LABELS_SHOWN })),
    place.change && place.archived !== true ? apiTry<LabelView>(`/v1/labels/${place.change}`) : null,
    place.change && place.into ? apiTry<RuleView[]>('/v1/rules') : null,
  ]);
  const all = allResult.ok ? allResult.data : [];
  const live = all.filter(l => !l.archivedAt);
  const archived = all.filter(l => l.archivedAt);
  const shown = matchResult ? (matchResult.ok ? matchResult.data : []) : live;
  const canConfirm = meResult.ok ? meResult.data.capabilities.canConfirm : true;

  // The label being changed: in the lists, or (archived or merged) asked for on its own.
  let changing: LabelView | undefined = place.change ? all.find(l => l.id === place.change) : undefined;
  let changeProblem = null;
  if (place.change && !changing) {
    const one = oneResult ?? await apiTry<LabelView>(`/v1/labels/${place.change}`);
    if (one.ok) changing = one.data;
    else changeProblem = one.problem;
  }
  const into = changing && place.into ? live.find(l => l.id === place.into && l.kind === changing.kind) : undefined;
  const rules = into ? rulesResult : null;

  const topics = shown.filter(l => l.kind === 'topic');
  const tags = shown.filter(l => l.kind === 'tag');
  const mentions = shown.filter(l => l.kind === 'mention');
  const choices = topicChoices(live);
  const pathOf = (label: LabelView) => broaderLine(live, label.id).map(l => l.name).join(' › ');
  const newLabels = newResult.ok ? newResult.data : null;
  const groups = newLabels ? newLabelGroups(newLabels.items) : [];

  return (
    <section className={s.page}>
      <header className={s.head}>
        <div className={s.headWords}>
          <h1>Topics and tags</h1>
          <p className="lede" data-testid="page-purpose">
            Labels say what your sources, passages and records are about, so that you can find them again by topic, by tag or by who and
            what they mention.
          </p>
        </div>
        <p className={s.headActions}>
          <a className="button" href="/labels?new=topic#new-topic" data-testid="main-action">
            New topic
          </a>
          <a className="button secondary" href="/labels/topics.ttl" download data-testid="skos-download">
            Download topics (SKOS)
          </a>
        </p>
      </header>
      <PageNotice notice={sp.notice} />
      {!allResult.ok ? <ProblemNotice problem={allResult.problem} title="The labels could not be shown." /> : null}
      {matchResult && !matchResult.ok ? <ProblemNotice problem={matchResult.problem} title="The filter could not be applied." /> : null}

      <div className={s.bar}>
        <form method="get" action="/labels" className={s.filter} role="search" aria-label="Filter labels">
          {place.archived ? <input type="hidden" name="archived" value="1" /> : null}
          <label htmlFor="labels-q" className="visually-hidden">
            Filter by name or synonym
          </label>
          <input id="labels-q" type="search" name="q" defaultValue={place.q ?? ''} placeholder="Name or synonym" maxLength={200} />
          <button type="submit" className="secondary">
            Filter
          </button>
          {place.q ? (
            <a className={s.textLink} href={labelsHref({ archived: place.archived })} data-testid="labels-clear">
              Show all
            </a>
          ) : null}
        </form>
        <p className={s.ways}>
          <a className={s.textLink} href="/rules">
            Rules that add labels
          </a>
          <a className={s.textLink} href="/suggestions" data-testid="all-suggestions">
            All suggestions
          </a>
        </p>
      </div>
      {place.q ? (
        <p className={s.found} role="status" data-testid="labels-filtered">
          {shown.length ? `${plural(shown.length, 'label matches', 'labels match')} “${place.q}”, by name or synonym.` : `No label matches “${place.q}”.`}
        </p>
      ) : null}

      {!newResult.ok ? <ProblemNotice problem={newResult.problem} title="The suggested new labels could not be loaded." /> : null}
      {groups.length ? (
        <section id="new-labels" className={`${s.panel} ${s.newLabels}`} aria-labelledby="new-labels-title" data-testid="new-labels">
          <h2 id="new-labels-title" className={s.panelTitle}>
            New labels suggested by AI<Count n={groups.length} />
          </h2>
          <p className={s.hint}>
            {canConfirm
              ? 'None of these exists yet. Confirming creates the label and puts it where the AI suggested it; rejecting means the AI does not suggest it there again.'
              : 'None of these exists yet. Only a person with authority creates and confirms them, or rejects them.'}{' '}
            <a href={suggestionsHref({ kind: 'new_label' })}>See each one with why it was suggested</a>
            {newLabels && newLabels.total > newLabels.items.length ? ` (the newest ${newLabels.items.length} of ${newLabels.total} are grouped here)` : ''}
          </p>
          <NewLabelGroups groups={groups} canConfirm={canConfirm} back="/labels" hash="new-labels" />
        </section>
      ) : null}

      {changeProblem ? <ProblemNotice problem={changeProblem} title="That label could not be shown." /> : null}
      {changing ? (
        <ChangePanel
          label={changing}
          place={place}
          live={live}
          choices={choices}
          into={into}
          rules={rules?.ok ? rules.data : []}
          canConfirm={canConfirm}
        />
      ) : null}

      <div className={s.layout}>
        <section className={s.panel} aria-labelledby="topics-title" data-testid="topics">
          <h2 id="topics-title" className={s.panelTitle}>
            Topics
          </h2>
          {place.q ? (
            topics.length ? (
              <ul className={s.branch}>
                {topics.map(t => (
                  <Row key={t.id} label={t} place={place} under={pathOf(t) || undefined} />
                ))}
              </ul>
            ) : (
              <p className={s.empty}>No topic matches.</p>
            )
          ) : topics.length ? (
            <Branch nodes={topicTree(topics)} place={place} />
          ) : (
            <p className={s.empty}>
              No topics yet. Start with “New topic” below: name one thing your sources are about. A topic can sit under a broader topic, and
              has synonyms.
            </p>
          )}
          <Tool label="New topic" testId="new-topic" id="new-topic" open={addingTopic}>
            <ActionForm action={createLabelAction} aria-label="New topic">
              <input type="hidden" name="kind" value="topic" />
              <label htmlFor="new-topic-name">Name</label>
              <input id="new-topic-name" name="name" required maxLength={200} autoComplete="off" />
              <label htmlFor="new-topic-parent">Under</label>
              <select id="new-topic-parent" name="parentLabelId" defaultValue="">
                <option value="">Nothing: at the top of the tree</option>
                {choices.map(c => (
                  <option key={c.label.id} value={c.label.id}>
                    {c.path.join(' › ')}
                  </option>
                ))}
              </select>
              <label htmlFor="new-topic-synonyms">Synonyms (optional, one per line)</label>
              <textarea id="new-topic-synonyms" name="synonyms" className="short" />
              <label htmlFor="new-topic-description">Description (optional)</label>
              <textarea id="new-topic-description" name="description" className={s.prose} maxLength={2000} />
              <SubmitButton>Create topic</SubmitButton>
            </ActionForm>
          </Tool>
        </section>

        <div className={s.side}>
          <section className={s.panel} aria-labelledby="tags-title" data-testid="tags">
            <h2 id="tags-title" className={s.panelTitle}>
              Tags
            </h2>
            {tags.length ? (
              <ul className={s.branch}>
                {tags.map(t => (
                  <Row key={t.id} label={t} place={place} />
                ))}
              </ul>
            ) : (
              <p className={s.empty}>
                {place.q ? 'No tag matches.' : 'No tags yet. A tag is a quick label of your own: add one with “New tag” below, or from a source while you read it.'}
              </p>
            )}
            <Tool label="New tag" testId="new-tag">
              <ActionForm action={createLabelAction} aria-label="New tag">
                <input type="hidden" name="kind" value="tag" />
                <label htmlFor="new-tag-name">Name</label>
                <input id="new-tag-name" name="name" required maxLength={200} autoComplete="off" />
                <SubmitButton>Create tag</SubmitButton>
              </ActionForm>
            </Tool>
          </section>

          <section className={s.panel} aria-labelledby="mentions-title" data-testid="mentions">
            <h2 id="mentions-title" className={s.panelTitle}>
              Mentions
            </h2>
            {mentions.length ? (
              MENTION_TYPES.map(type => {
                const group = mentions.filter(m => m.mentionType === type);
                if (!group.length) return null;
                return (
                  <div key={type} data-testid="mention-group" data-code={type}>
                    <h3 className={s.groupTitle} title={codeTitle(mentionTypeTerms, type)}>
                      {labelOf(mentionTypeTerms, type)}
                    </h3>
                    <ul className={s.branch}>
                      {group.map(m => (
                        <Row key={m.id} label={m} place={place} />
                      ))}
                    </ul>
                  </div>
                );
              })
            ) : (
              <p className={s.empty}>
                {place.q
                  ? 'No mention matches.'
                  : 'No mentions yet. A mention names a person, an app, a technology, an organisation, a link or a publication that comes up: add one with “New mention” below.'}
              </p>
            )}
            <Tool label="New mention" testId="new-mention">
              <ActionForm action={createLabelAction} aria-label="New mention">
                <input type="hidden" name="kind" value="mention" />
                <label htmlFor="new-mention-name">Name</label>
                <input id="new-mention-name" name="name" required maxLength={200} autoComplete="off" />
                <label htmlFor="new-mention-type">It names</label>
                <select id="new-mention-type" name="mentionType" required defaultValue="">
                  <option value="" disabled>
                    Choose
                  </option>
                  {MENTION_TYPES.map(type => (
                    <option key={type} value={type}>
                      {labelOf(mentionTypeTerms, type)}
                    </option>
                  ))}
                </select>
                <label htmlFor="new-mention-url">Web address (optional)</label>
                <input id="new-mention-url" name="url" type="url" maxLength={2000} autoComplete="off" placeholder="https://" />
                <SubmitButton>Create mention</SubmitButton>
              </ActionForm>
            </Tool>
          </section>
        </div>
      </div>

      <p className={`${s.hint} ${s.note}`}>
        Topics form one shared tree with synonyms; tags are quick labels of your own; mentions name people, apps, technologies,
        organisations, links and publications. A label never changes what it is on.
      </p>

      {place.archived ? (
        <section className={s.panel} aria-labelledby="archived-title" data-testid="archived">
          <h2 id="archived-title" className={s.panelTitle}>
            Archived
          </h2>
          {archived.length ? (
            <ul className={s.branch}>
              {archived.map(l => (
                <Row key={l.id} label={l} place={place} />
              ))}
            </ul>
          ) : (
            <p className={s.empty}>Nothing is archived. To archive a label, choose “Change” on its row.</p>
          )}
          <p className={s.footLinks}>
            <a className={s.textLink} href={labelsHref({ q: place.q })}>
              Hide archived labels
            </a>
          </p>
        </section>
      ) : (
        <p className={s.footLinks}>
          <a className={s.textLink} href={labelsHref({ q: place.q, archived: true }, undefined, 'archived-title')} data-testid="show-archived">
            Show archived labels
          </a>
        </p>
      )}
    </section>
  );
}

type ChangeProps = {
  label: LabelView;
  place: LabelsPlace;
  live: LabelView[];
  choices: { label: LabelView; path: string[] }[];
  into: LabelView | undefined;
  rules: RuleView[];
  canConfirm: boolean;
};

/** Changing one label: its words, where a topic sits, making a tag a topic, merging (asked first) and archiving. */
function ChangePanel({ label, place, live, choices, into, rules, canConfirm }: ChangeProps) {
  const kindWord = labelOf(labelKindTerms, label.kind).toLowerCase();
  const done = labelsHref({ q: place.q, archived: place.archived }, undefined, `label-${label.id}`);
  if (label.mergedIntoLabelId) {
    return (
      <section id="change" className={s.changePanel} aria-labelledby="change-title" data-testid="change-panel">
        <h2 id="change-title" className={s.changeTitle}>
          {label.name}
        </h2>
        <p className="notice warn" role="status" data-testid="label-merged">
          This {kindWord} was merged into another one, so it cannot be changed. <a href={`/labels/${label.mergedIntoLabelId}`}>Go to the label it went into</a>
        </p>
        <p>
          <a className={s.textLink} href={done}>
            Done
          </a>
        </p>
      </section>
    );
  }
  const below = narrowerIds(live, label.id);
  const moveChoices = choices.filter(c => c.label.id !== label.id && !below.has(c.label.id));
  const mergeChoices =
    label.kind === 'topic'
      ? choices.filter(c => c.label.id !== label.id).map(c => ({ id: c.label.id, text: c.path.join(' › ') }))
      : live.filter(l => l.kind === label.kind && l.id !== label.id).map(l => ({ id: l.id, text: l.name }));
  const narrower = live.filter(l => l.kind === 'topic' && l.parentLabelId === label.id);
  const usingRules = rules.filter(r => r.action.labelId === label.id);
  const moving = [label.name, ...label.synonyms].filter(n => !into || n.toLowerCase() !== into.name.toLowerCase());

  return (
    <section id="change" className={s.changePanel} aria-labelledby="change-title" data-testid="change-panel" data-label={label.id}>
      <div className={s.changeHead}>
        <div className={s.changeName}>
          <h2 id="change-title" className={s.changeTitle}>
            Change “{label.name}”
          </h2>
          <span className="tag" data-code={label.kind} title={codeTitle(labelKindTerms, label.kind)}>
            {labelOf(labelKindTerms, label.kind)}
          </span>
          {label.archivedAt ? <span className="tag warn">Archived</span> : null}
        </div>
        <p className={s.changeLinks}>
          <a className={s.textLink} href={`/labels/${label.id}`}>
            See what it is on
          </a>
          <a className={s.textLink} href={done} data-testid="change-done">
            Done
          </a>
        </p>
      </div>

      <div className={s.changeGrid}>
        <ActionForm action={saveLabelAction} aria-label="Name, synonyms and description" className={s.changeForm} testId="label-save">
          <h3 className={s.formTitle}>Name, synonyms and description</h3>
          <input type="hidden" name="labelId" value={label.id} />
          <label htmlFor="change-name">Name</label>
          <input id="change-name" name="name" required maxLength={200} defaultValue={label.name} autoComplete="off" />
          <label htmlFor="change-synonyms">Synonyms (one per line)</label>
          <textarea id="change-synonyms" name="synonyms" className="short" defaultValue={label.synonyms.join('\n')} />
          <label htmlFor="change-description">Description</label>
          <textarea id="change-description" name="description" className={s.prose} maxLength={2000} defaultValue={label.description} />
          {label.kind === 'mention' ? (
            <>
              <label htmlFor="change-url">Web address</label>
              <input id="change-url" name="url" type="url" maxLength={2000} defaultValue={label.url ?? ''} autoComplete="off" placeholder="https://" />
            </>
          ) : null}
          <SubmitButton>Save</SubmitButton>
        </ActionForm>

        <div className={s.changeSide}>
          {label.kind === 'topic' ? (
            <ActionForm action={moveTopicAction} aria-label="Where the topic sits" className={s.changeForm} testId="label-move">
              <h3 className={s.formTitle}>Where it sits</h3>
              <input type="hidden" name="labelId" value={label.id} />
              <label htmlFor="change-parent">Under</label>
              <select id="change-parent" name="parentLabelId" defaultValue={label.parentLabelId ?? ''}>
                <option value="">Nothing: at the top of the tree</option>
                {moveChoices.map(c => (
                  <option key={c.label.id} value={c.label.id}>
                    {c.path.join(' › ')}
                  </option>
                ))}
              </select>
              <p className={s.hint}>Its narrower topics move with it. A topic cannot go under itself or under one of its own narrower topics.</p>
              <SubmitButton className="secondary">Move</SubmitButton>
            </ActionForm>
          ) : null}

          {label.kind === 'tag' ? (
            <ActionForm action={promoteTagAction} aria-label="Make it a topic" className={s.changeForm} testId="label-promote">
              <h3 className={s.formTitle}>Make it a topic</h3>
              <input type="hidden" name="labelId" value={label.id} />
              <p className={s.hint}>It joins the shared topic tree, at the top. Everything it is on keeps it. You can move it under a broader topic afterwards.</p>
              <SubmitButton className="secondary">Make it a topic</SubmitButton>
            </ActionForm>
          ) : null}

          {canConfirm ? (
            <div className={s.changeForm} data-testid="label-merge">
              <h3 className={s.formTitle}>Merge into another {kindWord}</h3>
              {mergeChoices.length ? (
                <form method="get" action="/labels" aria-label={`Choose the ${kindWord} to merge into`}>
                  {place.q ? <input type="hidden" name="q" value={place.q} /> : null}
                  {place.archived ? <input type="hidden" name="archived" value="1" /> : null}
                  <input type="hidden" name="change" value={label.id} />
                  <label htmlFor="change-into">Merge “{label.name}” into</label>
                  <select id="change-into" name="into" required defaultValue={into?.id ?? ''}>
                    <option value="" disabled>
                      Choose a {kindWord}
                    </option>
                    {mergeChoices.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.text}
                      </option>
                    ))}
                  </select>
                  <p className={s.hint}>Only labels of the same kind merge. You see what moves before anything changes.</p>
                  <button type="submit" className="secondary">
                    Show what moves
                  </button>
                </form>
              ) : (
                <p className={s.hint}>There is no other {kindWord} to merge it into.</p>
              )}
            </div>
          ) : null}

          {canConfirm ? (
            <ActionForm action={archiveLabelAction} aria-label={label.archivedAt ? 'Unarchive' : 'Archive'} className={s.changeForm} testId="label-archive">
              <h3 className={s.formTitle}>{label.archivedAt ? 'Unarchive' : 'Archive'}</h3>
              <input type="hidden" name="labelId" value={label.id} />
              <input type="hidden" name="archived" value={label.archivedAt ? 'false' : 'true'} />
              <p className={s.hint}>
                {label.archivedAt
                  ? 'It shows in the lists again and can be added to things again.'
                  : 'It is hidden from the lists and cannot be added to anything new. Wherever it already is, it stays. You can unarchive it later.'}
              </p>
              <SubmitButton className="secondary">{label.archivedAt ? 'Unarchive' : 'Archive'}</SubmitButton>
            </ActionForm>
          ) : (
            <p className={s.hint}>Merging and archiving need a person with authority.</p>
          )}
        </div>
      </div>

      {into ? (
        <div id="merge" className={s.confirm} role="region" aria-labelledby="merge-title" data-testid="merge-confirm">
          <h3 id="merge-title" className={s.formTitle}>
            Merge “{label.name}” into “{into.name}”?
          </h3>
          <ul className={s.confirmList}>
            <li>
              Everything “{label.name}” is on moves to “{into.name}”: {plural(label.assignmentCount, 'confirmed label', 'confirmed labels')}
              {label.suggestionCount ? ` and ${plural(label.suggestionCount, 'suggestion', 'suggestions')}` : ''}. Where both were on the same thing,
              one stays, confirmed if either was.
            </li>
            <li data-testid="merge-synonyms">
              {andList(moving.map(n => `“${n}”`))} {moving.length === 1 ? 'becomes a synonym' : 'become synonyms'} of “{into.name}”.
            </li>
            {narrower.length ? (
              <li>
                Its narrower {narrower.length === 1 ? 'topic moves' : 'topics move'} under “{into.name}”: {andList(narrower.map(n => `“${n.name}”`))}.
              </li>
            ) : null}
            {usingRules.length ? (
              <li>
                {plural(usingRules.length, 'rule that adds', 'rules that add')} “{label.name}” will add “{into.name}” instead.
              </li>
            ) : null}
            <li>“{label.name}” stays readable and leads to “{into.name}”. A merge cannot be undone. No source, passage or record changes.</li>
          </ul>
          <ActionForm action={mergeLabelAction} aria-label={`Merge ${label.name} into ${into.name}`} className={s.confirmActions}>
            <input type="hidden" name="labelId" value={label.id} />
            <input type="hidden" name="into" value={into.id} />
            <SubmitButton className="danger">Merge</SubmitButton>
            <a className={s.textLink} href={labelsHref({ ...place, into: undefined }, undefined, 'change')}>
              Keep them apart
            </a>
          </ActionForm>
        </div>
      ) : null}
    </section>
  );
}
