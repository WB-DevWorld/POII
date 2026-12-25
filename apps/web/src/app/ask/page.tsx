// ADR-0020 §9: /ask, "Ask POII". The message box Home has (components/ai/MessageBox: "Look in", the model and "How
// POII answers" behind the box's button, with, under "Ask once", the approval's scope (§7: this chat, the task, the
// provider and model, the material, its spending limit and its end), and "Find only, no AI" under it), then the
// person's chats, newest first, with a link to every chat. On a phone, with scripting on, the box is docked at the foot of
// the screen (ADR-0023 §2; ask.module.css, AskDock); without scripting it stays in the form, under the mode. `?source=` asks about one source ("Ask POII about this source", the reading
// view); with `?revision=` and `?select=` it pins that passage ("Ask about this passage", the selection bar).
//
// A server page: the only scripts are the form's (draft saving, and Enter to send). Without JavaScript the form posts and
// the chat opens with a full page load.
//
// ADR-0024 §13: someone who may ask with AI chooses how a new chat works: "From my records" (the default, as before) or
// "Work with a model" (`?mode=model` starts with it). The second adds "Look in", the earlier chats, Attach, "Your own
// instructions", the most one question may cost, and its own "How POII answers"; `?project=` starts its "Look in" with one
// of the person's projects ("Ask in this project", a project's page) and is ignored for anything else. Both modes' parts are in the one form;
// the stylesheet shows those of the mode chosen (ask.module.css, .modeForm), with or without JavaScript.
import type { Metadata } from 'next';
import {
  AI_CONSENT_DEFAULT_CEILING_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, CHAT_ATTACHMENT_MAX_BYTES, CHAT_ATTACHMENTS_PER_MESSAGE,
  CHAT_INSTRUCTIONS_MAX_CHARS, CHAT_SCOPE_MAX_CHATS, CHAT_WORK_TURN_LIMIT_MAX_USD, CHAT_WORK_TURN_LIMIT_USD, type AiUsageResponse, type BrowseResponse, type ChatView, type FolderView, type SourceDetail,
  type SourceSpanView,
} from '@poii/contracts';
import { AskDock } from '@/components/ai/AskDock';
import { AskHowFields } from '@/components/ai/AskHowFields';
import { AskModeFields, AskWorkFields } from '@/components/ai/AskWorkFields';
import { FindOnlyChip, LookIn, MessageBox } from '@/components/ai/MessageBox';
import { Icon } from '@/components/Icon';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { DraftForm } from '@/app/offline/DraftForm';
import {
  ASK_DEFAULT_TIER, ASK_MESSAGE_MAX, askHref, chatHref, consentModelWords, consentsForChat, coveringConsent, howChoices, leftOutWords, leftWordsAll,
  modelChoices, modelsLeftOut, parseModel, pinnedOf, startingHow,
} from '@/lib/ai-ask';
import { meTry } from '@/lib/me';
import { frameCall } from '@/lib/frame';
import { expiryChoices } from '@/lib/ai-consent';
import { aiSetup } from '@/lib/ai-setup';
import { formatUsd } from '@/lib/ai-spending';
import { ATTACH_FORM_MAX_BYTES, lookInGroups, modeParam, WORK_DEFAULT_TIER, WORK_FIELD_NAMES } from '@/lib/ai-work';
import { apiTry, query } from '@/lib/api';
import { filesHref } from '@/lib/files';
import { fromFirstPage } from '@/lib/folders';
import { formatDay } from '@/lib/format';
import { LOOK_IN_ALL, lookInFiles } from '@/lib/home';
import { chatScopeTerms, labelOf } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { startChatAction } from './actions';
import s from './ask.module.css';

export const metadata: Metadata = { title: 'Ask POII' };

/** Items read for the files "Look in" offers, and how many it offers beside the whole workspace (as Home). */
const LOOK_IN_READ = 24;
const LOOK_IN_FILES = 12;

export default async function AskPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const all = first(sp.all) === '1';
  const sourceParam = first(sp.source);
  const pinnedParam = pinnedOf(sourceParam, first(sp.revision), first(sp.select));
  // Everything at once (owner's page budget: two rounds): the files "Look in" offers and the pinned passage are read
  // before the answer on who is asking, since the API decides what each may read, the AI parts too (lib/ai-setup.ts).
  const [me, person, chats, source, span, browse, frame, setup] = await Promise.all([
    meTry(),
    offlinePerson(),
    apiTry<ChatView[]>(`/v1/chats${query({ mine: all ? undefined : '1', limit: 50 })}`),
    sourceParam && /^[0-9a-f-]{36}$/i.test(sourceParam) ? apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(sourceParam)}`) : null,
    pinnedParam && /^[0-9a-f-]{36}$/i.test(pinnedParam.sourceId)
      ? apiTry<SourceSpanView>(
        `/v1/sources/${encodeURIComponent(pinnedParam.sourceId)}/revisions/${encodeURIComponent(pinnedParam.revisionId)}/span${query({
          startChar: pinnedParam.startChar, endChar: pinnedParam.endChar,
        })}`,
      )
      : null,
    // The files "Look in" offers, as on Home, where the address names no source.
    !sourceParam ? apiTry<BrowseResponse>(`/v1/browse?limit=${LOOK_IN_READ}`) : null,
    frameCall(),
    aiSetup('folders'),
  ]);
  const canAsk = me.ok && me.data.capabilities.canPropose;
  const mayUseAi = me.ok && (me.data.allowed?.includes('ai_execute') ?? false);
  const aiOn = me.ok && me.data.aiEnabled;
  const ai = canAsk && aiOn && mayUseAi;
  // The spending left comes with the menu's own call when it is there (lib/frame).
  const framed: AiUsageResponse | null = frame?.ok ? frame.data.aiUsage : null;
  const usage = ai ? (framed ? ({ ok: true, data: framed } as const) : await apiTry<AiUsageResponse>('/v1/ai/usage')) : null;
  const status = ai ? setup.status : null;
  const consents = ai ? setup.consents : null;
  // ADR-0024 §3: "Look in" offers every project and each of its folders, read only for someone who may ask with AI.
  const filing = ai && setup.folders ? await fromFirstPage(setup.folders) : null;
  const allLive = filing?.projects.ok ? filing.projects.data.filter(p => !p.archivedAt) : [];
  // `?project=`: only a project of the person's that is not archived, and never beside a source the address names.
  const projectParam = first(sp.project);
  const askedProject = sourceParam ? undefined : allLive.find(p => p.id === projectParam);
  const firstLive = allLive.slice(0, 50);
  const liveProjects = askedProject && !firstLive.includes(askedProject) ? [askedProject, ...firstLive] : firstLive;
  const folders = filing?.folders.ok ? filing.folders.data : new Map<string, FolderView[]>();

  // The one source a chat may be about: not a chat, and not marked never send to AI (the API refuses both).
  const scoped = source?.ok && source.data.kind !== 'chat' && source.data.aiAllowed ? source.data : null;
  const pinned = scoped && pinnedParam && span?.ok ? { ...pinnedParam, text: span.data.text, revisionNo: span.data.revisionNo } : null;

  // The provider and model of the new chat: the settings' provider at Ask POII's own tier unless the person picks another.
  // The most capable model only for someone whose allowance includes it (ADR-0022).
  const providers = status?.ok ? status.data.providers.filter(p => p.configured) : [];
  const askTier = (status?.ok ? status.data.tasks.find(t => t.task === 'ask')?.tier : undefined) ?? ASK_DEFAULT_TIER;
  const defaultProvider = status?.ok ? status.data.defaultProvider ?? providers[0]?.provider ?? null : null;
  const options = modelChoices(providers, askTier, me.ok ? me.data.allowed : undefined, defaultProvider);
  const leftOut = modelsLeftOut(providers, me.ok ? me.data.allowed : undefined);
  // The model the box starts with (MessageBox checks the recommended one, else the first).
  const selectedModel = parseModel((options.find(o => o.recommended) ?? options[0])?.value ?? '');
  const lookIn = canAsk && browse?.ok ? lookInFiles(browse.data.items.filter(item => !item.source.archivedAt), LOOK_IN_FILES) : [];

  // ADR-0019 §2: a standing approval covers a new chat when it names Ask POII at the provider and model the form starts
  // with and waits for no renewal (as on a chat page); an approval to ask once covers one chat. Another model chosen in
  // the form is checked again before the chat is made (actions.ts).
  const actorId = me.ok ? me.data.actor.id : '';
  const standing = consents?.ok
    ? coveringConsent(consentsForChat(consents.data.consents, actorId, ''), selectedModel?.provider ?? null, selectedModel?.tier ?? null)
    : null;
  const context = {
    aiOn: aiOn && options.length > 0,
    mayUseAi,
    canGrant: consents?.ok ? consents.data.canGrant : false,
    chatMaySendAi: true,
    consent: standing,
    starting: true,
  };
  const choices = howChoices(context);
  const checked = startingHow(context, first(sp.how));
  const material = scoped ? `One source: ${scoped.title}` : 'Whole workspace';
  const neverSend = !!scoped && !scoped.aiAllowed;

  // ADR-0024: "Work with a model", for someone who may ask with AI. Its own task and tier (`work`, mid), its own model
  // choice, and the approvals that name `work`; a chat started from a source names that file in its scope.
  // Its model is the work part's own select (AskHowFields `models`): the models the message box offers, the settings'
  // provider at the work tier recommended; the message box's model belongs to "From my records".
  const offerWork = ai && options.length > 0;
  const workTier = (status?.ok ? status.data.tasks.find(t => t.task === 'work')?.tier : undefined) ?? WORK_DEFAULT_TIER;
  const workModels = modelChoices(providers, workTier, me.ok ? me.data.allowed : undefined, defaultProvider);
  const workOptions = workModels.map(o => ({
    value: o.value, label: `${o.name} · ${o.hint}${o.recommended ? ' (the usual for Work with a model)' : ''}`, disabled: false,
  }));
  const workSelected = (workModels.find(o => o.recommended) ?? workModels[0])?.value ?? '';
  const workModel = parseModel(workSelected);
  const workStanding = consents?.ok
    ? coveringConsent(consentsForChat(consents.data.consents, actorId, '', 'work'), workModel?.provider ?? null, workModel?.tier ?? null, 'work')
    : null;
  const workContext = { ...context, consent: workStanding };
  const workChoices = howChoices(workContext);
  const workChecked = startingHow(workContext, first(sp.how));
  const mode = offerWork ? modeParam(first(sp.mode)) : 'records';
  const ownChats = chats.ok ? chats.data.filter(c => c.createdByActorId === actorId && !c.archivedAt).map(c => ({ id: c.id, title: c.title })) : [];

  return (
    <section className={s.page} data-testid="ask-page">
      <h1>Ask POII</h1>
      <p className="lede">
        Ask about what you decided. POII answers from confirmed records first, shows what each statement rests on, and says so when
        nothing covers your question. An answer is never a record, and nothing here confirms anything.
      </p>
      <PageNotice notice={sp.notice} />

      {source && !source.ok ? <ProblemNotice problem={source.problem} title="The source to ask about could not be loaded." /> : null}
      {source?.ok && !scoped ? (
        <p className="notice warn" role="status" data-testid="ask-scope-refused">
          {source.data.kind === 'chat'
            ? 'That source is an Ask POII chat, and a chat cannot be asked about. The question below is about the whole workspace.'
            : 'That source is marked never send to AI, so Ask POII cannot draw on it. The question below is about the whole workspace.'}
        </p>
      ) : null}

      {canAsk ? (
        <section className={`${s.box} ${s.modeForm}`} aria-labelledby="ask-new-heading" data-testid="ask-new">
          <h2 id="ask-new-heading" className="visually-hidden">Ask a question</h2>
          <div className={offerWork ? s.recordsPart : undefined}>
          {scoped ? (
            <p className={s.scoped} data-testid="ask-scope" data-code="source">
              <Icon name="document" />
              <span>
                <span className={s.scopedOn}>{labelOf(chatScopeTerms, 'source')}:</span>{' '}
                <a href={`/sources/${encodeURIComponent(scoped.id)}/read`}>{scoped.title}</a>. POII draws only on it and the records that quote it.
              </span>
              <a href={askHref()}>Ask about the whole workspace instead</a>
            </p>
          ) : null}
          {pinned ? (
            <>
              <p className={s.pinnedLead}>The passage you selected, from revision {pinned.revisionNo}, goes with your question:</p>
              <blockquote className={s.pinned} data-testid="ask-pinned">
                {pinned.text}
              </blockquote>
            </>
          ) : null}
          </div>
          <DraftForm
            action={startChatAction}
            aria-label="Ask POII a question"
            testId="ask-start-form"
            draft={draftSpec(person, 'ask-message', scoped ? [scoped.id] : [], scoped ? `source:${scoped.id}` : null, neverSend)}
          >
            <input type="hidden" name="formKey" value={crypto.randomUUID()} />
            {scoped ? <input type="hidden" name="scopeSourceId" value={scoped.id} /> : null}
            {pinned ? (
              <>
                <input type="hidden" name="pinnedSourceId" value={pinned.sourceId} />
                <input type="hidden" name="pinnedRevisionId" value={pinned.revisionId} />
                <input type="hidden" name="pinned" value={`${pinned.startChar}-${pinned.endChar}`} />
              </>
            ) : null}
            {offerWork ? <AskModeFields idPrefix="ask-new" checked={mode} /> : null}
            <MessageBox
              fieldId="ask-new-message"
              maxLength={ASK_MESSAGE_MAX}
              placeholder="What do you need back?"
              dock="ask"
              lookIn={
                scoped ? null : (
                  <LookIn id="ask-look-in" testId="ask-look-in" describedBy="ask-look-in-hint">
                    <option value="" data-code="workspace">{LOOK_IN_ALL}</option>
                    {lookIn.length ? (
                      <optgroup label="One file" data-code="source">
                        {lookIn.map(file => (
                          <option key={file.value} value={file.value}>
                            {file.label}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </LookIn>
                )
              }
              ways={choices}
              consentMode={standing?.mode}
              models={{ choices: choices.some(how => how !== 'without_ai') ? options : [] }}
              menu={
                <>
                  {leftOut && choices.some(how => how !== 'without_ai') ? (
                    <p className="hint" data-testid="ask-models-left-out">{leftOutWords(leftOut)}</p>
                  ) : null}
                  <AskHowFields
                    idPrefix="ask-new"
                    choices={choices}
                    checked={checked}
                    consent={standing}
                    consentCovers={standing ? consentModelWords(standing) : null}
                    approval={{
                      chat: 'The chat this question starts',
                      material,
                      model: null,
                      perRequestMax: null,
                      left: leftWordsAll(usage?.ok ? usage.data : null, providers.map(p => p.provider)),
                      ceilingDefault: (AI_CONSENT_DEFAULT_CEILING_USD.once ?? 1).toFixed(2),
                      maxCeiling: formatUsd(AI_CONSENT_MAX_CEILING_USD),
                      expiry: expiryChoices('once', AI_CONSENT_EXPIRY_HOURS),
                    }}
                  />
                  {!aiOn ? (
                    <p className="hint" data-testid="ask-ai-off">
                      AI is off on this POII, so POII answers with what it finds, labelled, at no cost.
                    </p>
                  ) : !mayUseAi ? (
                    <p className="hint" data-testid="ask-no-spend">
                      Only someone who may spend on AI asks with AI. POII answers you with what it finds, labelled, at no cost.
                    </p>
                  ) : null}
                </>
              }
              chips={choices.some(how => how !== 'without_ai') ? <FindOnlyChip /> : null}
            />
            {offerWork ? (
              <div className={s.workPart} data-testid="ask-work-part">
                <AskWorkFields
                  idPrefix="ask-new-work"
                  lookIn={{ groups: lookInGroups(liveProjects, folders), selected: askedProject ? `project:${askedProject.id}` : 'named', named: scoped ? [{ id: scoped.id, title: scoped.title }] : [] }}
                  chats={{ own: ownChats, kind: 'none', named: [], max: CHAT_SCOPE_MAX_CHATS }}
                  attach={{
                    perMessage: CHAT_ATTACHMENTS_PER_MESSAGE, maxMb: Math.round(CHAT_ATTACHMENT_MAX_BYTES / (1024 * 1024)),
                    formMb: Math.round(ATTACH_FORM_MAX_BYTES / (1024 * 1024)),
                  }}
                  instructions={{ value: '', max: CHAT_INSTRUCTIONS_MAX_CHARS }}
                  turnLimit={{ value: CHAT_WORK_TURN_LIMIT_USD.toFixed(2), max: formatUsd(CHAT_WORK_TURN_LIMIT_MAX_USD) }}
                />
                <AskHowFields
                  idPrefix="ask-new-work"
                  mode="model"
                  names={WORK_FIELD_NAMES}
                  testPrefix="ask-work"
                  choices={workChoices}
                  checked={workChecked}
                  consent={workStanding}
                  consentCovers={workStanding ? consentModelWords(workStanding, 'work') : null}
                  models={workOptions.length ? { options: workOptions, selected: workSelected } : null}
                  approval={null}
                />
              </div>
            ) : null}
            {scoped ? null : (
              // Where "Look in" looks, read out with the list.
              <p className="visually-hidden" id="ask-look-in-hint" data-testid="ask-scope" data-code="workspace">
                {labelOf(chatScopeTerms, 'workspace')}: POII draws on every source and record, except what is marked never send to AI. Or one of
                the files you brought in lately; for another file, open it and choose &ldquo;Ask POII about this source&rdquo;.
              </p>
            )}
          </DraftForm>
          <AskDock />
        </section>
      ) : (
        <p className="notice" role="status" data-testid="ask-read-only">
          Asking needs a role that may add records for review. You can read the chats below.
        </p>
      )}

      <section aria-labelledby="ask-chats-heading" data-testid="ask-chats">
        <h2 id="ask-chats-heading">{all ? 'All chats' : 'Your chats'}</h2>
        {chats.ok ? (
          chats.data.length ? (
            <ul className={s.chats}>
              {chats.data.map(chat => (
                <li key={chat.id} data-testid="ask-chat">
                  <a className={s.chatLink} href={chatHref(chat.id)}>
                    <span className={s.chatTile}><Icon name="chat" /></span>
                    <span className={s.chatWords}>
                    <span className={s.chatTitle}>{chat.title}</span>
                    <span className={s.chatMeta}>
                      <span data-code={chat.scope.kind}>{labelOf(chatScopeTerms, chat.scope.kind)}</span> ·{' '}
                      {chat.turnCount === 1 ? '1 question' : `${chat.turnCount} questions`} · {formatDay(chat.updatedAt)}
                      {all && chat.createdByDisplayName ? ` · ${chat.createdByDisplayName}` : ''}
                      {chat.archivedAt ? ' · archived' : ''}
                      {chat.aiAllowedRequested ? '' : ' · never send to AI'}
                    </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint" data-testid="ask-no-chats">{all ? 'Nobody has asked POII anything yet.' : 'You have not asked POII anything yet.'}</p>
          )
        ) : (
          <ProblemNotice problem={chats.problem} title="The chats could not be loaded." />
        )}
        <p className="row">
          {all ? <a href={askHref()}>Only your chats</a> : <a href={askHref({ all: true })} data-testid="ask-all-chats">All chats</a>}
          <a href={filesHref({ view: 'unfiled' })}>Chats in Files and folders, with the other unfiled sources</a>
        </p>
      </section>
    </section>
  );
}
