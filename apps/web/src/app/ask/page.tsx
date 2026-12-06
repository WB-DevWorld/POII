// ADR-0020 §9: /ask, "Ask POII". The question box with the mode line and, under "Ask once", the approval's scope (§7:
// this chat, the task, the provider and model, the material, its spending limit and its end), then the person's chats,
// newest first, with a link to every chat. `?source=` asks about one source ("Ask POII about this source", the reading
// view); with `?revision=` and `?select=` it pins that passage ("Ask about this passage", the selection bar).
//
// A server page: the only scripts are the form's (draft saving and Ctrl+Enter). Without JavaScript the form posts and
// the chat opens with a full page load.
import type { Metadata } from 'next';
import {
  AI_CONSENT_DEFAULT_CEILING_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiConsentsResponse, type AiStatusResponse,
  type AiUsageResponse, type ChatView, type MeResponse, type SourceDetail, type SourceSpanView,
} from '@poii/contracts';
import { SubmitButton } from '@/components/ActionForm';
import { AskHowFields } from '@/components/ai/AskHowFields';
import { AskMessageField } from '@/components/ai/AskMessageField';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { DraftForm } from '@/app/offline/DraftForm';
import {
  ASK_DEFAULT_TIER, ASK_MESSAGE_MAX, askHref, chatHref, consentModelWords, consentsForChat, coveringConsent, howChoices, leftWordsAll, modelChoices,
  modelValue, parseModel, pinnedOf, startingHow,
} from '@/lib/ai-ask';
import { expiryChoices } from '@/lib/ai-consent';
import { formatUsd } from '@/lib/ai-spending';
import { apiTry, query } from '@/lib/api';
import { filesHref } from '@/lib/files';
import { formatDay } from '@/lib/format';
import { chatScopeTerms, labelOf } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { startChatAction } from './actions';
import s from './ask.module.css';

export const metadata: Metadata = { title: 'Ask POII' };

export default async function AskPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const all = first(sp.all) === '1';
  const sourceParam = first(sp.source);
  const pinnedParam = pinnedOf(sourceParam, first(sp.revision), first(sp.select));
  const [me, person, chats, source] = await Promise.all([
    apiTry<MeResponse>('/v1/me'),
    offlinePerson(),
    apiTry<ChatView[]>(`/v1/chats${query({ mine: all ? undefined : '1', limit: 50 })}`),
    sourceParam && /^[0-9a-f-]{36}$/i.test(sourceParam) ? apiTry<SourceDetail>(`/v1/sources/${encodeURIComponent(sourceParam)}`) : null,
  ]);
  const canAsk = me.ok && me.data.capabilities.canPropose;
  const mayUseAi = me.ok && (me.data.allowed?.includes('ai_execute') ?? false);
  const aiOn = me.ok && me.data.aiEnabled;
  const ai = canAsk && aiOn && mayUseAi;
  const [status, consents, usage, span] = await Promise.all([
    ai ? apiTry<AiStatusResponse>('/v1/ai/status') : null,
    ai ? apiTry<AiConsentsResponse>('/v1/ai/consents') : null,
    ai ? apiTry<AiUsageResponse>('/v1/ai/usage') : null,
    pinnedParam && source?.ok
      ? apiTry<SourceSpanView>(
        `/v1/sources/${encodeURIComponent(pinnedParam.sourceId)}/revisions/${encodeURIComponent(pinnedParam.revisionId)}/span${query({
          startChar: pinnedParam.startChar, endChar: pinnedParam.endChar,
        })}`,
      )
      : null,
  ]);

  // The one source a chat may be about: not a chat, and not marked never send to AI (the API refuses both).
  const scoped = source?.ok && source.data.kind !== 'chat' && source.data.aiAllowed ? source.data : null;
  const pinned = scoped && pinnedParam && span?.ok ? { ...pinnedParam, text: span.data.text, revisionNo: span.data.revisionNo } : null;

  // The provider and model of the new chat: the settings' provider at Ask POII's own tier unless the person picks another.
  // The most capable model only for someone whose allowance includes it (ADR-0022).
  const providers = status?.ok ? status.data.providers.filter(p => p.configured) : [];
  const askTier = (status?.ok ? status.data.tasks.find(t => t.task === 'ask')?.tier : undefined) ?? ASK_DEFAULT_TIER;
  const options = modelChoices(providers, askTier, me.ok ? me.data.allowed : undefined);
  const defaultProvider = status?.ok ? status.data.defaultProvider ?? providers[0]?.provider ?? null : null;
  const selected = options.find(o => !o.disabled && o.value === (defaultProvider ? modelValue(defaultProvider, askTier) : ''))?.value
    ?? options.find(o => !o.disabled)?.value ?? '';
  const selectedModel = parseModel(selected);

  // ADR-0019 §2: a standing approval covers a new chat when it names Ask POII at the provider and model the form starts
  // with and waits for no renewal (as on a chat page); an approval to ask once covers one chat. Another model chosen in
  // the form is checked again before the chat is made (actions.ts).
  const actorId = me.ok ? me.data.actor.id : '';
  const standing = consents?.ok
    ? coveringConsent(consentsForChat(consents.data.consents, actorId, ''), selectedModel?.provider ?? null, selectedModel?.tier ?? null)
    : null;
  const context = {
    aiOn: aiOn && options.some(o => !o.disabled),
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
        <section className={`card ${s.box}`} aria-labelledby="ask-new-heading" data-testid="ask-new">
          <h2 id="ask-new-heading">Ask a question</h2>
          {scoped ? (
            <p data-testid="ask-scope" data-code="source">
              <strong>{labelOf(chatScopeTerms, 'source')}:</strong> <a href={`/sources/${encodeURIComponent(scoped.id)}/read`}>{scoped.title}</a>. POII
              draws only on it and the records that quote it. <a href={askHref()}>Ask about the whole workspace instead</a>
            </p>
          ) : (
            <p className="hint" data-testid="ask-scope" data-code="workspace">
              {labelOf(chatScopeTerms, 'workspace')}: POII draws on every source and record, except what is marked never send to AI.
            </p>
          )}
          {pinned ? (
            <>
              <p>The passage you selected, from revision {pinned.revisionNo}, goes with your question:</p>
              <blockquote className={s.pinned} data-testid="ask-pinned">
                {pinned.text}
              </blockquote>
            </>
          ) : null}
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
            <label htmlFor="ask-new-message">Your question</label>
            <AskMessageField id="ask-new-message" maxLength={ASK_MESSAGE_MAX} describedBy="ask-new-message-hint" className={s.messageField} />
            <p className="hint" id="ask-new-message-hint">
              At most {ASK_MESSAGE_MAX.toLocaleString('en-US')} characters. Send, or press Ctrl+Enter.
            </p>
            <AskHowFields
              idPrefix="ask-new"
              choices={choices}
              checked={checked}
              consent={standing}
              consentCovers={standing ? consentModelWords(standing) : null}
              models={choices.some(how => how !== 'without_ai') && options.length ? { options, selected } : null}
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
            <div className={s.send}>
              <SubmitButton>Send</SubmitButton>
            </div>
          </DraftForm>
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
                    <span className={s.chatTitle}>{chat.title}</span>
                    <span className={s.chatMeta}>
                      <span data-code={chat.scope.kind}>{labelOf(chatScopeTerms, chat.scope.kind)}</span> ·{' '}
                      {chat.turnCount === 1 ? '1 question' : `${chat.turnCount} questions`} · {formatDay(chat.updatedAt)}
                      {all && chat.createdByDisplayName ? ` · ${chat.createdByDisplayName}` : ''}
                      {chat.archivedAt ? ' · archived' : ''}
                      {chat.aiAllowedRequested ? '' : ' · never send to AI'}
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
