// ADR-0020 §9: /ask/[id], one Ask POII chat. It opens at the latest turns (ten at a time, the newest last; "Earlier
// questions" loads the ones before), each a section with a heading: the question drawn as the reading view draws the
// chat's text, with its marks (components/MarkedText.tsx), and the answer with its details (ChatTurn.tsx). At the bottom,
// the message box (4,000 characters) with the mode line and Send. A new answer is announced in a polite live region;
// after a send the page opens at the new turn (`#turn-<n>`).
//
// A server page; its only scripts are the job watcher while an answer is on its way, draft saving and Enter to send.
// Without JavaScript every action is a form post and a full page load, and "Check again" reloads while it waits.
// Nothing here confirms or approves a record: marks are confirmed in the reading view, which every mark leads to. A mark
// shows its state as the reading view does: a confirmed decision that an approval has since replaced reads Replaced.
//
// ADR-0023 §2 and §4, the New look: the chat sits beside its evidence (ChatEvidence.tsx: where it was said, the marks,
// what was sent), beside it on a desktop, over it from the side on a tablet, a sheet from the foot on a phone, opened by
// links. The message box is Home's (components/ai/MessageBox): its button names the chat's model and opens "How POII
// answers". On a phone, with scripting on, it is docked at the foot of the screen, above the on-screen keyboard
// (AskDock); without scripting it sits at the end of the chat. On a tablet and a desktop it stays at the foot of the
// chat's column as the chat scrolls (chat.module.css, no script).
//
// The prototype's chat: the page opens with a row, not a big title: "Ask POII" › the chat's title, and "Saved in POII",
// which opens the chat in the reading view. A citation's numbered chip opens the panel at that place (`cite`). The
// approval in force is one quiet line under the message box.
//
// ADR-0024 §13, a chat of "Work with a model": its scope in one line at the top ("Looks in: … · change", and "Stop
// sharing with the model" while an approval covers it), each question's attachments, steps and reads (WorkTurn.tsx), and
// a message box with Attach and "Your own instructions". Its approvals name the task `work`. A PDF, an office file or a
// picture attached is read by a job first (the owner's decision of 2026-12-14): the question says "Reading the file…"
// while it is read (the job watcher; "Check again" without JavaScript), and how a reading the address names ended.
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import {
  AI_CONSENT_DEFAULT_CEILING_USD, AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, CHAT_ATTACH_FILE_JOB, CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_ATTACHMENTS_PER_MESSAGE, CHAT_INSTRUCTIONS_MAX_CHARS, CHAT_MAX_TURNS, type AiConsentView, type AiSentView,
  type AiUsageResponse, type ChatDetail, type ChatTurnPreviewResponse, type ChatTurnView, type CurrentDecision, type JobView,
  type ReadingMark, type ReadingView,
} from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AskCheckField } from '@/components/ai/AskCheckField';
import { AskDock } from '@/components/ai/AskDock';
import { AskHowFields, type ApprovalFacts } from '@/components/ai/AskHowFields';
import { AskWorkFields } from '@/components/ai/AskWorkFields';
import { MessageBox } from '@/components/ai/MessageBox';
import { markedText } from '@/components/MarkedText';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { DraftForm } from '@/app/offline/DraftForm';
import { withdrawConsentAction } from '@/app/settings/ai/actions';
import {
  announcement, answerEnd, ASK_DEFAULT_TIER, ASK_MESSAGE_MAX, attachmentFailureCode, CHAT_PAGE_TURNS, chatHref, chatReadingHref, citeParam,
  consentsForChat, coveringConsent, evidenceHref, evidenceParam, evidenceTurn, failureOpening, failureWords, howChoices, isId, leftWords,
  mayChooseTier, modelValue, numberedPlaces, offersTopModel, readingParam, replacedConsent, scopeHref, shortModelName, startingHow, turnAnchor,
  turnParam, type HowContext,
} from '@/lib/ai-ask';
import { frameCall } from '@/lib/frame';
import { ATTACH_FORM_MAX_BYTES, GO_ON_WORDS, scopeLine, turnAttachments, WORK_DEFAULT_TIER } from '@/lib/ai-work';
import { meTry } from '@/lib/me';
import { aiSetup } from '@/lib/ai-setup';
import { consentModelsWords, consentTimeWords, consentUseWords, expiryChoices } from '@/lib/ai-consent';
import { formatUsd, providerLabel, tierLabel } from '@/lib/ai-spending';
import { apiTry, query } from '@/lib/api';
import { aiConsentModeTerms, chatModeTerms, chatScopeTerms, codeTitle, labelOf } from '@/lib/labels';
import { markdownSpans } from '@/lib/markdown';
import { first, type SearchParams } from '@/lib/notices';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { mayBeReplaced, replacedBy, replacedStateOf } from '@/lib/replacing';
import { sendMessageAction, sendTurnAction } from '../actions';
import s from '../ask.module.css';
import e from './chat.module.css';
import { ChatCheck } from './ChatCheck';
import { ChatEvidence } from './ChatEvidence';
import { ChatTurn } from './ChatTurn';
import { workParts } from './WorkTurn';

export const metadata: Metadata = { title: 'Ask POII chat' };

type Params = Promise<{ id: string }>;

/** The question of a turn as the reading view draws it, with its marks; null when the text does not line up. */
function questionOf(turn: ChatTurnView, reading: ReadingView | null, render: ((range: readonly [number, number]) => ReactNode[]) | null): ReactNode | null {
  if (!reading || !render) return null;
  const blocks = reading.layout.blocks.filter(b => b.type === 'message' && b.start < turn.message.endChar && b.end > turn.message.startChar);
  if (blocks.length !== 1) return null;
  const block = blocks[0]!;
  const text = reading.revision.contentText;
  if (block.ranges.map(([a, b]) => text.slice(a, b)).join('\n') !== turn.message.text) return null;
  return block.ranges.flatMap((range, i) => (i ? ['\n', ...render(range)] : render(range)));
}

export default async function ChatPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  // `?before=`: the turns before that one (the API's `nextBefore`, 2 to 51).
  const beforeText = first(sp.before) ?? '';
  const before = /^\d{1,2}$/.test(beforeText) && Number(beforeText) >= 2 && Number(beforeText) <= CHAT_MAX_TURNS + 1 ? Number(beforeText) : null;
  if (!isId(id)) {
    return (
      <section className={s.page}>
        <h1>Ask POII chat</h1>
        <p className="notice warn" role="status">There is no chat at this address. <a href="/ask">Ask POII</a></p>
      </section>
    );
  }
  // The page's own reads at once with what asking with AI needs, and with how the readings the address names (`reading`,
  // after a send that waited for attached files) ended: one list of the newest such jobs, however many it names.
  const readingAsked = readingParam(first(sp.reading));
  const [detail, reading, me, person, frame, setup, readingJobs] = await Promise.all([
    apiTry<ChatDetail>(`/v1/chats/${encodeURIComponent(id)}${query({ before: before ?? undefined, limit: CHAT_PAGE_TURNS })}`),
    apiTry<ReadingView>(`/v1/sources/${encodeURIComponent(id)}/reading`),
    meTry(),
    offlinePerson(),
    frameCall(),
    aiSetup(),
    readingAsked.length ? apiTry<JobView[]>(`/v1/jobs${query({ kind: CHAT_ATTACH_FILE_JOB, limit: 50 })}`) : null,
  ]);

  if (!detail.ok) {
    return (
      <section className={s.page}>
        <p className="crumbs"><a href="/ask">Ask POII</a></p>
        <h1>Ask POII chat</h1>
        {detail.problem.status === 404 ? (
          <p className="notice warn" role="status">This chat is not available. It may have been deleted.</p>
        ) : (
          <ProblemNotice problem={detail.problem} title="The chat could not be loaded." />
        )}
        <p><a href="/ask">Back to Ask POII</a></p>
      </section>
    );
  }

  const chat = detail.data;
  const actorId = me.ok ? me.data.actor.id : '';
  const mine = chat.createdByActorId === actorId;
  const canPropose = me.ok && me.data.capabilities.canPropose;
  const mayUseAi = me.ok && (me.data.allowed?.includes('ai_execute') ?? false);
  const aiOn = me.ok && me.data.aiEnabled;
  const ai = mine && aiOn && mayUseAi;
  const scopeSourceId = chat.scope.kind === 'source' ? chat.scope.sourceId : null;
  // ADR-0024: a chat of "Work with a model" (its mode is fixed at its start).
  const isWork = chat.mode === 'model';
  const work = isWork ? chat.work : null;
  const task = isWork ? 'work' : 'ask';

  // The turns of this page, oldest first; the newest of the chat decides what the page offers.
  const turns = [...chat.turns].reverse();
  // The chat's text as the reading view lays it out, with its marks: those on a question are drawn in it, those on the
  // text after it, up to the next question (lib/ai-ask.ts answerEnd), are listed under its answer. On an earlier page
  // the next question is not on the page, and the chat's layout says where it starts.
  const view = reading.ok ? reading.data : null;
  const onQuestion = (m: ReadingMark, turn: ChatTurnView) => m.startChar < turn.message.endChar && m.endChar > turn.message.startChar;
  const answerMarks = (turn: ChatTurnView, next: ChatTurnView | undefined) => {
    if (!view) return [];
    const end = answerEnd(turn, next, { turnCount: chat.turnCount, blocks: view.layout.blocks, textLength: view.revision.contentText.length });
    return end === null ? [] : view.marks.filter(m => m.startChar >= turn.message.endChar && m.startChar < end);
  };
  // Whether an approval replaced a confirmed decision is known from the decisions in force (lib/replacing.ts), as in
  // the reading view: asked for only when this page shows a confirmed decision, with the page's other reads.
  // The evidence panel (ChatEvidence.tsx): the view and the question the address names. It lists every mark of the
  // chat, so a confirmed decision among them may read Replaced too.
  const evidenceAsked = evidenceParam(first(sp.evidence));
  const evidenceView = evidenceAsked ?? 'where';
  const shownTurn = evidenceTurn(turns, turnParam(first(sp.turn)));
  const asksReplaced = turns.some((turn, i) =>
    (view?.marks ?? []).some(m => mayBeReplaced(m) && onQuestion(m, turn)) || answerMarks(turn, turns[i + 1]).some(mayBeReplaced))
    || (evidenceView === 'marks' && (view?.marks ?? []).some(mayBeReplaced));
  const readsSent = evidenceView === 'sent' && !!shownTurn?.previewId && shownTurn.state !== 'waiting';
  // "Check before it is sent" as a short sheet over the chat (`?check=<n>`, ChatCheck.tsx; owner decision 34): for the
  // newest question while it is not sent, by the person who may send it with AI. Its preview is made here, as the full
  // page makes one on every visit; an address that names anything else opens the chat alone.
  const checkNo = before ? null : turnParam(first(sp.check));
  const latest = turns[turns.length - 1];
  const checking = checkNo !== null && latest?.turnNo === checkNo && (latest.state === 'unsent' || latest.state === 'failed')
    && ai && canPropose && !chat.archivedAt && chat.aiAllowedRequested && !(chat.scope.kind === 'source' && !chat.scope.sourceId);
  // "Where it was said" opens at one place of the answer (`cite`, else its first): a passage is told with who said it,
  // where and when, read from its source's text at the revision cited.
  const places = shownTurn?.answer && shownTurn.state !== 'answered_without_ai' ? numberedPlaces(shownTurn.answer.statements).places : [];
  const focus = evidenceView === 'where' ? (places[(citeParam(first(sp.cite)) ?? 1) - 1] ?? places[0]) : undefined;
  const focusPassage = focus && focus.href && !focus.recordId && focus.sourceId && focus.revisionId ? focus : undefined;
  const focusIsChat = !!focusPassage && view !== null && focusPassage.sourceId === chat.id && focusPassage.revisionId === view.revision.id;

  // ADR-0024 §6 with ADR-0025 (the owner's decision of 2026-12-14): files of the newest question still being read, and
  // how the readings the address names (`reading`, after a send that waited) ended when they attached nothing.
  const attaching = mine ? work?.attaching ?? [] : [];
  const readingIds = mine ? readingAsked : [];
  const endedIds = new Set(readingIds.filter(jobId => !attaching.some(a => a.jobId === jobId)));

  const status = ai ? setup.status : null;
  const consents = ai ? setup.consents : null;
  const [usage, scopeSource, current, sent, focusRead, checkPreview] = await Promise.all([
    // The spending left comes with the menu's own call when it is there (lib/frame).
    ai ? (frame?.ok && frame.data.aiUsage ? ({ ok: true, data: frame.data.aiUsage } as const) : apiTry<AiUsageResponse>('/v1/ai/usage')) : null,
    // The source a source chat is about is named in the chat itself (owner's page budget).
    scopeSourceId ? ({ ok: true, data: chat.scopeSource } as const) : null,
    asksReplaced ? apiTry<CurrentDecision[]>('/v1/decisions/current') : null,
    readsSent ? apiTry<AiSentView>(`/v1/ai/sent/${encodeURIComponent(shownTurn!.previewId!)}`) : null,
    focusPassage && !focusIsChat
      ? apiTry<ReadingView>(`/v1/sources/${encodeURIComponent(focusPassage.sourceId!)}/reading${query({ revisionId: focusPassage.revisionId! })}`)
      : null,
    // Making a preview sends nothing: it stores the request's sha256 and estimate, never its text.
    checking ? apiTry<ChatTurnPreviewResponse>(`/v1/chats/${encodeURIComponent(chat.id)}/turns/${checkNo}/preview`, { method: 'POST' }) : null,
  ]);
  const focusReading = focusIsChat ? view : focusRead?.ok ? focusRead.data : null;
  // A mark's state: as its record says, and Replaced too for a confirmed decision an approval replaced. When the
  // decisions in force could not be read, as its record says; the marks are shown all the same.
  const stateOf = replacedStateOf(current?.ok ? replacedBy(current.data) : new Map<string, never>());

  const newest = before ? undefined : turns[turns.length - 1];
  const scopeGone = chat.scope.kind === 'source' && !chat.scope.sourceId;
  // A question of this mode waiting for the person's check is still on its way: no new message until it ends.
  const waiting = turns.some(t => t.state === 'waiting' || t.state === 'to_check');

  // The chat's provider and model: its own, or what it gets the first time it is sent with AI (the settings' provider at
  // Ask POII's own tier).
  const askTier = (status?.ok ? status.data.tasks.find(t => t.task === task)?.tier : undefined) ?? (isWork ? WORK_DEFAULT_TIER : ASK_DEFAULT_TIER);
  const provider = chat.provider ?? (status?.ok ? status.data.defaultProvider : null);
  const tier = chat.tier ?? askTier;
  // ADR-0022: the most capable model only for someone whose allowance includes it; the API refuses the rest with the
  // same code as no AI at all, so the words say which it is.
  const mayTop = me.ok && mayChooseTier(me.data.allowed, 'top');
  const topTierMissing = mayUseAi && !mayChooseTier(me.ok ? me.data.allowed : undefined, tier);
  const offered = status?.ok && provider ? status.data.providers.find(p => p.provider === provider) : undefined;
  const modelInfo = offered?.tiers.find(t => t.tier === tier);
  const mineConsents = consents?.ok ? consentsForChat(consents.data.consents, actorId, chat.id, task) : [];
  const covering: AiConsentView | null = coveringConsent(mineConsents, provider, tier, task);
  const context: HowContext = {
    aiOn: aiOn && !!modelInfo?.available,
    mayUseAi,
    canGrant: consents?.ok ? consents.data.canGrant : false,
    chatMaySendAi: chat.aiAllowedRequested && !scopeGone,
    consent: covering,
    starting: false,
  };
  const choices = howChoices(context);
  const checked = startingHow(context, first(sp.how));
  const replaced = consents?.ok && provider ? replacedConsent(mineConsents, chat.id, provider) : null;
  const material = chat.scope.kind === 'source'
    ? `${labelOf(chatScopeTerms, 'source')}: ${scopeSource?.data ? scopeSource.data.title : 'no longer held'}`
    : labelOf(chatScopeTerms, 'workspace');
  // In a chat of this mode, "Ask once" approves on "Check before it is sent" (ADR-0024 §3), not in the message box.
  const approval: ApprovalFacts | null = provider && modelInfo && !isWork
    ? {
      chat: 'This chat',
      material,
      model: `${providerLabel(provider)} · ${tierLabel(tier)} · ${modelInfo.model}`,
      perRequestMax: modelInfo.perRequestMaxUsd !== null ? formatUsd(modelInfo.perRequestMaxUsd) : null,
      left: leftWords(usage?.ok ? usage.data : null, provider),
      ceilingDefault: (AI_CONSENT_DEFAULT_CEILING_USD.once ?? 1).toFixed(2),
      maxCeiling: formatUsd(AI_CONSENT_MAX_CEILING_USD),
      expiry: expiryChoices('once', AI_CONSENT_EXPIRY_HOURS),
      ...(replaced && replaced.id !== covering?.id ? { replaces: replaced.id } : {}),
    }
    : null;
  const modelField = provider ? <input type="hidden" name="model" value={modelValue(provider, tier)} /> : null;
  const howFields = (prefix: string) => (
    <AskHowFields idPrefix={prefix} mode={chat.mode} choices={choices} checked={checked} consent={covering} approval={approval} />
  );
  // The parts of a message box of this mode: the mode, Attach, and "Your own instructions" as they are set now.
  const attachLimits = {
    perMessage: CHAT_ATTACHMENTS_PER_MESSAGE, maxMb: Math.round(CHAT_ATTACHMENT_MAX_BYTES / (1024 * 1024)), formMb: Math.round(ATTACH_FORM_MAX_BYTES / (1024 * 1024)),
  };
  const workFields = (prefix: string, withInstructions: boolean) => isWork ? (
    <>
      <input type="hidden" name="mode" value="model" />
      {withInstructions ? <input type="hidden" name="instructionsWas" value={work?.instructions?.text ?? ''} /> : null}
      <AskWorkFields
        idPrefix={prefix}
        lookIn={null}
        chats={null}
        attach={attachLimits}
        instructions={withInstructions ? { value: work?.instructions?.text ?? '', max: CHAT_INSTRUCTIONS_MAX_CHARS } : null}
        turnLimit={null}
      />
    </>
  ) : null;

  // The question of each turn is drawn from the chat's text, with its marks.
  const renderer = view
    ? markedText({
      text: view.revision.contentText,
      md: markdownSpans(view.revision.contentText),
      marks: view.marks,
      markHref: m => chatReadingHref(chat.id, m.evidenceId),
      stateOf,
      labelSuffix: ', open in the reading view',
    }).renderRange
    : null;

  // "This did not help" (ADR-0020 §4): under the newest answer from a provider, while a more capable model is set up.
  const topReady = !!offered?.tiers.find(t => t.tier === 'top')?.available;
  const offerTop = (turn: ChatTurnView) => offersTopModel({
    ai, mayTop, newest: turn === newest, answeredByProvider: !!turn.answer?.provider, chatTier: chat.tier, topReady,
    aiAllowedRequested: chat.aiAllowedRequested, archived: !!chat.archivedAt,
  });

  // The question "This did not help" puts back in the box.
  const againNo = turnParam(first(sp.again));
  const againTurn = againNo
    ? turns.find(t => t.turnNo === againNo) ?? (await apiTry<ChatTurnView>(`/v1/chats/${encodeURIComponent(chat.id)}/turns/${againNo}`).then(r => (r.ok ? r.data : undefined)))
    : undefined;

  const failed = first(sp.failed);
  const canWrite = mine && canPropose;
  const atLimit = chat.turnCount >= CHAT_MAX_TURNS;
  const showBox = canWrite && !chat.archivedAt && !atLimit && !scopeGone && !waiting && !before;

  /** Send for the newest question when it was not sent, or has no answer; not while a file attached to it is read. */
  const sendForm = (turn: ChatTurnView): ReactNode =>
    canWrite && turn === newest && (turn.state === 'unsent' || turn.state === 'failed') && !chat.archivedAt && !scopeGone && !readingFor(turn)?.pending.length ? (
      <ActionForm action={sendTurnAction} aria-label={`Send question ${turn.turnNo}`} testId="ask-send-turn-form" className={s.box}>
        <input type="hidden" name="formKey" value={crypto.randomUUID()} />
        <input type="hidden" name="chatId" value={chat.id} />
        <input type="hidden" name="turnNo" value={turn.turnNo} />
        {/* The turn's job as drawn: a second press after it was sent only opens it (lib/ai-ask.ts sentSinceDrawn). */}
        <input type="hidden" name="drawnJob" value={turn.jobId ?? ''} />
        {/* With JavaScript, "Ask every time" opens the check as a short sheet over the chat (ChatCheck.tsx). */}
        <AskCheckField />
        {modelField}
        {workFields(`turn-${turn.turnNo}`, false)}
        {howFields(`turn-${turn.turnNo}`)}
        <div className={s.send}>
          <SubmitButton>{turn.state === 'failed' ? 'Send again' : 'Send'}</SubmitButton>
        </div>
      </ActionForm>
    ) : null;

  // The panel's links keep the page of turns; "Close" goes back to the question it showed. An answer's "N sources" and
  // its chips open "Where it was said".
  const evidenceFor = (turn: ChatTurnView) => evidenceHref(chat.id, { before, view: 'where', turn: turn.turnNo });
  const citeFor = (turn: ChatTurnView) => (cite: number) => evidenceHref(chat.id, { before, view: 'where', turn: turn.turnNo, cite });
  const closeHref = chatHref(chat.id, { before: before ?? undefined }, shownTurn ? turnAnchor(shownTurn.turnNo) : undefined);
  // "How POII answers" is behind the message box's button, and drawn open in the page when there is something to fill
  // in or to see again: an approval to give, a send that failed, or a way the address asked for.
  const howOpen = checked === 'approve' || !!failed || !!first(sp.how);

  const readingEnded = (readingJobs?.ok ? readingJobs.data : [])
    .filter(job => endedIds.has(job.id) && (job.status === 'failed' || job.status === 'cancelled'))
    .map(job => ({ jobId: job.id, code: attachmentFailureCode(job.error?.code) }));
  const readingFor = (turn: ChatTurnView) => {
    if (!mine || turn !== newest) return null;
    const pending = attaching.filter(a => a.turnNo === turn.turnNo).map(a => a.jobId);
    if (!pending.length && !readingEnded.length) return null;
    return { pending, ended: readingEnded, checkHref: chatHref(chat.id, { reading: [...new Set([...pending, ...readingIds])] }, turnAnchor(turn.turnNo)) };
  };

  return (
    <section className={e.chatPage} data-testid="ask-chat-page" data-chat={chat.id}>
      <div className={e.layout}>
      <div className={e.column}>
      {/* The head as a row (the prototype's chat): the way back, the chat's title as the page's h1 at the size of the
          words around it, and "Saved in POII", which opens the chat in the reading view. */}
      <div className={e.head}>
        <p className={`crumbs ${e.crumb}`}>
          <a href="/ask">Ask POII</a>
          <span className={e.crumbSep} aria-hidden="true">›</span>
        </p>
        <h1 className={e.title}>{chat.title}</h1>
        <a className={e.saved} href={chatReadingHref(chat.id)} data-testid="ask-reading-link">
          <span className="tag ok">
            <span aria-hidden="true">✓ </span>Saved in POII
          </span>
          <span className="visually-hidden">: open it in the reading view</span>
        </a>
      </div>
      <p className={s.facts} data-testid="ask-chat-facts">
        {isWork ? (
          <span data-code="model" title={codeTitle(chatModeTerms, 'model')}>{labelOf(chatModeTerms, 'model')}</span>
        ) : (
        <span data-code={chat.scope.kind}>
          {chat.scope.kind === 'source' && scopeSourceId && scopeSource?.data ? (
            <>
              {labelOf(chatScopeTerms, 'source')}: <a href={`/sources/${encodeURIComponent(scopeSourceId)}/read`}>{scopeSource.data.title}</a>
            </>
          ) : (
            material
          )}
        </span>
        )}
        {mine ? '' : ` · started by ${chat.createdByDisplayName ?? 'someone'}`}
        {chat.provider && chat.tier ? ` · ${providerLabel(chat.provider)} · ${tierLabel(chat.tier)}` : ''}
        {chat.aiAllowedRequested ? '' : ' · never send to AI'}
      </p>
      {work ? (
        <div className={s.scopeLine} data-testid="ask-work-scope-line" data-files={work.scope.scope.files.kind} data-chats={work.scope.scope.chats.kind}>
          <span>{scopeLine(work)}</span>
          {mine && !chat.archivedAt ? (
            <a href={scopeHref(chat.id)} aria-label="change what the model may read" data-testid="ask-work-scope-change">change</a>
          ) : null}
          {ai && covering ? (
            <ActionForm action={withdrawConsentAction} className="bare inline" aria-label="Stop sharing with the model" testId="ask-work-stop-form">
              <input type="hidden" name="consentId" value={covering.id} />
              <input type="hidden" name="back" value={`/ask/${chat.id}`} />
              <SubmitButton className="secondary">Stop sharing with the model</SubmitButton>
            </ActionForm>
          ) : null}
        </div>
      ) : null}
      {/* A phone and a tablet: the evidence opens over the chat. A desktop shows it beside the chat, always. */}
      <p className={e.opener}>
        <a className={e.ghost} href={evidenceHref(chat.id, { before, view: evidenceView, turn: shownTurn?.turnNo })} data-testid="ask-evidence-open">
          Show the evidence: where it was said, marks, what was sent
        </a>
      </p>

      <PageNotice notice={sp.notice} />
      {first(sp.withdrawn) ? (
        <p className="notice ok" role="status" data-testid="ask-withdrawn">
          Your approval is withdrawn. POII asks again before it sends; a question already on its way finishes and is counted.
        </p>
      ) : null}
      {failed && /^[a-z_]{1,40}$/.test(failed) ? (
        <div className="notice danger" role="alert" data-testid="ask-failed" data-code={failed}>
          <strong>{failureOpening(failed)}</strong> {failureWords(failed, { topTierMissing })}
          <div className="hint mono">{failed}</div>
        </div>
      ) : null}
      {chat.neverSendNote ? (
        <p className="notice warn" role="status" data-testid="ask-never-send-note">{chat.neverSendNote}</p>
      ) : null}
      {chat.archivedAt ? (
        <p className="notice" role="status">This chat is archived: it is kept and readable, and sends nothing. Unarchive it on its source page to ask again.</p>
      ) : null}
      {scopeGone ? <p className="notice warn" role="status">{failureWords('chat_scope_gone')}</p> : null}
      {!reading.ok ? <ProblemNotice problem={reading.problem} title="The chat's marks could not be loaded; its words are shown without them." /> : null}

      {/* ADR-0020 §9: a new answer is announced here. Drawn on every load, so a refresh that brings the answer changes it. */}
      <p className="visually-hidden" role="status" aria-live="polite" data-testid="ask-live">
        {announcement(newest)}
      </p>

      {chat.nextBefore ? (
        <p>
          <a href={chatHref(chat.id, { before: chat.nextBefore })} data-testid="ask-earlier">Earlier questions</a>
        </p>
      ) : null}
      {before ? (
        <p>
          <a href={chatHref(chat.id)}>The newest questions</a>
        </p>
      ) : null}

      <ol className={s.turns} aria-label="Questions and answers">
        {turns.map((turn, i) => (
          <ChatTurn
            key={turn.turnNo}
            chatId={chat.id}
            scope={chat.scope.kind}
            turn={turn}
            question={questionOf(turn, view, renderer)}
            answerMarks={answerMarks(turn, turns[i + 1])}
            stateOf={stateOf}
            leftOut={chat.leftOut.find(l => l.turnNo === turn.turnNo)}
            mine={mine}
            canPropose={canPropose}
            offerTop={offerTop(turn)}
            chatProvider={chat.provider}
            topTierMissing={topTierMissing}
            before={before}
            sendForm={sendForm(turn)}
            evidenceHref={evidenceFor(turn)}
            citeHref={citeFor(turn)}
            evidenceShown={turn === shownTurn}
            work={isWork ? workParts({
              chatId: chat.id,
              turn,
              attachments: turnAttachments(work, turn.turnNo),
              mine,
              mayWrite: canWrite && !chat.archivedAt && !atLimit && !before,
              sentEvidenceHref: evidenceHref(chat.id, { before, view: 'sent', turn: turn.turnNo }),
              reading: readingFor(turn),
            }) : null}
          />
        ))}
      </ol>
      {!turns.length ? <p className="hint">This chat has no questions yet.</p> : null}

      {showBox ? (
        <section id="ask-message" className={`${s.box} ${e.dock}`} aria-labelledby="ask-message-heading" data-testid="ask-message">
          <h2 id="ask-message-heading" className="visually-hidden">{againTurn ? 'Ask again' : 'Ask a follow-up question'}</h2>
          <DraftForm
            action={sendMessageAction}
            aria-label="Ask POII a follow-up question"
            testId="ask-message-form"
            draft={draftSpec(person, 'ask-message', [chat.id], `source:${chat.id}`, !chat.aiAllowed)}
          >
            <input type="hidden" name="formKey" value={crypto.randomUUID()} />
            <input type="hidden" name="chatId" value={chat.id} />
            {modelField}
            {/* The message box Home and /ask have (MessageBox): the chat keeps its model, so its button names it and opens
                "How POII answers" only (in a chat of "Work with a model", Attach and "Your own instructions" first); open
                in the page when there is something to fill in or to see again. */}
            <MessageBox
              fieldId="ask-message-field"
              maxLength={ASK_MESSAGE_MAX}
              placeholder="Ask a follow-up"
              defaultValue={againTurn?.message.text ?? (isWork && first(sp.goon) === '1' ? GO_ON_WORDS : undefined)}
              dock="chat"
              ways={choices}
              consentMode={covering?.mode}
              mode={chat.mode}
              models={{ fixed: modelInfo?.model ? shortModelName(modelInfo.model) : null }}
              menuOpen={howOpen}
              menu={
                <>
                  {provider && modelInfo?.model ? (
                    <p className="hint" data-testid="ask-chat-model">
                      This chat answers with {shortModelName(modelInfo.model)} ({providerLabel(provider)} · {tierLabel(tier)}). A chat keeps its
                      model; for another, start a new chat.
                    </p>
                  ) : null}
                  {workFields('ask-next', true)}
                  {howFields('ask-next')}
                </>
              }
            />
          </DraftForm>
          <AskDock />
        </section>
      ) : canWrite && atLimit ? (
        <p className="notice" role="status" data-testid="ask-limit">
          This chat holds the most questions a chat can ({CHAT_MAX_TURNS}). <a href="/ask">Continue in a new chat</a>
        </p>
      ) : !mine && !before ? (
        <p className="hint" data-testid="ask-not-yours">Only the person who started this chat asks in it. <a href="/ask">Start your own chat</a></p>
      ) : null}
      {/* The approval in force, in one quiet line under the box (the prototype's): what it covers, what is spent and
          left, its end, Withdraw and what it was used for. */}
      {ai && covering ? (
        <div className={e.approval} data-testid="ask-consent-line" data-consent={covering.id} data-mode={covering.mode}>
          <p>
            <span title={codeTitle(aiConsentModeTerms, covering.mode)}>Your approval: {labelOf(aiConsentModeTerms, covering.mode)}</span> ·{' '}
            {covering.subject.kind === 'workspace' ? 'Whole workspace' : 'This chat'} · {providerLabel(covering.provider)} · {consentModelsWords(covering.tasks)} ·{' '}
            <span data-testid="ask-consent-spent">{consentUseWords(covering)}</span> · {consentTimeWords(covering)}.
          </p>
          {/* A chat of "Work with a model" ends it with "Stop sharing with the model", on its scope line. */}
          {isWork ? null : (
            <ActionForm action={withdrawConsentAction} className="bare inline" aria-label="Withdraw your approval" testId="ask-withdraw-form">
              <input type="hidden" name="consentId" value={covering.id} />
              <input type="hidden" name="back" value={`/ask/${chat.id}`} />
              <SubmitButton className={e.quietButton}>Withdraw</SubmitButton>
            </ActionForm>
          )}
          <a href={`/settings/ai/approvals/${encodeURIComponent(covering.id)}`}>What it was used for</a>
        </div>
      ) : null}
      {checkPreview && checkNo !== null ? (
        <ChatCheck chatId={chat.id} turnNo={checkNo} preview={checkPreview} usage={usage} cancelHref={chatHref(chat.id, {}, turnAnchor(checkNo))} />
      ) : null}
      </div>

      <ChatEvidence
        chatId={chat.id}
        before={before}
        turn={shownTurn}
        view={evidenceView}
        open={evidenceAsked !== null}
        marks={view ? view.marks : null}
        text={view ? view.revision.contentText : null}
        stateOf={stateOf}
        sent={sent}
        places={places}
        focus={focus}
        focusReading={focusReading}
        closeHref={closeHref}
      />
      </div>
    </section>
  );
}
