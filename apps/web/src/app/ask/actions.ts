'use server';

// ADR-0020 §6, §7 and §9: the server actions of Ask POII. Every call goes to the API over HTTP; the API enforces
// never-send, caps, approvals, single-use previews and who may send, whatever these pages offer.
//
// A question is saved first; from then on every action ends with a redirect to the chat, so a full page load shows what
// happened (without JavaScript too). A send waits up to 20 seconds for the answer, then the page shows "Waiting for the
// answer" with the job watcher. A refusal after the question is saved goes into the address as its code, never as text.
// Each drawing of a form carries its own key (`formKey`): pressing twice saves and sends once. Under "Ask once" a second
// press after the first one sent only opens the turn, so it never gives a second approval that would replace the one
// the first send is going under; a send under a new approval has a key of its own.
//
// Nothing here confirms or approves a record: an answer is shown, never recorded as a record, and a proposal becomes a
// candidate only when a person presses "Propose as candidate". An "approval" is ADR-0019's, to send and to spend.
//
// ADR-0024 §13, "Work with a model": the same actions take a chat of the second mode (the form's `mode`). Its files are
// attached after the message is saved (each uploaded, then attached to the turn: the API recognises it by its content and
// may refuse it, and nothing is sent then). A PDF, an office file or a picture is read by a job of the API's before it is
// attached (the owner's decision of 2026-12-14): the action waits for it as it waits for an answer, and when it takes
// longer the chat says "Reading the file…" and the question is sent with Send once it is read. "Your own instructions"
// are saved before the message they go with. Asking
// once and asking every time both open the question's "Check before it is sent" (§3): asking once approves there, for
// the chat, and sends (approveWorkAction). The scope is changed on its own page (setScopeAction).
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, CHAT_ATTACHMENT_MAX_BYTES, CHAT_ATTACHMENTS_PER_MESSAGE, CHAT_INSTRUCTIONS_MAX_CHARS,
  CHAT_SCOPE_MAX_CHATS, CHAT_SCOPE_MAX_FILES, CHAT_WORK_TURN_LIMIT_MAX_USD, type AiConsentsResponse, type AiConsentView, type AiProvider, type AiTier,
  type ChatAttachmentAcceptedResponse, type ChatAttachmentSavedResponse, type ChatCreatedResponse, type ChatInstructionsSavedResponse, type ChatProposalSavedResponse,
  type ChatScopeSavedResponse, type ChatTurnSavedResponse, type ChatTurnSentResponse, type ChatTurnView, type ChatUpdatedResponse, type JobView,
  type MeResponse, type UploadView,
} from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import {
  approvalBody, ASK_POLL_MS, ASK_WAIT_MS, attachmentFailureCode, beforeParam, chatHref, checkSheetHref, coversNewChat, failureOpening, failureWords,
  formKeyOf, howOf, isId, mayChooseTier, parseMessage, parseModel, parseStartForm, previewHref, sentSinceDrawn, turnAnchor, turnParam,
  type ApprovalBody, type AskHow, type ChatTask,
} from '@/lib/ai-ask';
import { attachedFiles, modeOf, parseInstructions, parseScope, parseTurnLimit, parseWorkStart, roundCheckHref, type WorkLimits } from '@/lib/ai-work';
import { apiJson, toProblem } from '@/lib/api';

const LIMITS = { expiryHours: AI_CONSENT_EXPIRY_HOURS, maxCeilingUsd: AI_CONSENT_MAX_CEILING_USD };
const WORK_LIMITS: WorkLimits = {
  scopeMaxFiles: CHAT_SCOPE_MAX_FILES,
  scopeMaxChats: CHAT_SCOPE_MAX_CHATS,
  attachmentsPerMessage: CHAT_ATTACHMENTS_PER_MESSAGE,
  attachmentMaxBytes: CHAT_ATTACHMENT_MAX_BYTES,
  instructionsMaxChars: CHAT_INSTRUCTIONS_MAX_CHARS,
  turnLimitMaxUsd: CHAT_WORK_TURN_LIMIT_MAX_USD,
};
/** How long attaching waits for an upload to be put together (a job of the API's) before it gives up. */
const UPLOAD_WAIT_MS = 15_000;
/** How long sending waits for the files attached to be read (the API's jobs), as long as it waits for an answer. */
const ATTACH_READ_WAIT_MS = ASK_WAIT_MS;
/** A chat id that names no chat, to check an approval's fields before anything is saved. */
const NO_CHAT = '00000000-0000-4000-8000-000000000000';

type SendBody = { previewId: string } | { consentId: string } | { withoutAi: true };

/**
 * Goes to `href` with the page drawn afresh. A redirect that changes only the #part of the address (the next question
 * of the chat, another proposal) would otherwise show the page the browser already holds, without the change just made.
 */
function goTo(href: string): never {
  try {
    refresh();
  } catch {
    // Outside a server action there is nothing kept to refresh.
  }
  redirect(href);
}

const invalid = (message: string): ActionState => ({ ok: false, problem: { code: 'invalid_input', message } });
const chatPath = (chatId: string) => `/v1/chats/${encodeURIComponent(chatId)}`;
const field = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

/** Looks at the turn until it is no longer waiting, for at most ASK_WAIT_MS (ADR-0020 §6). */
async function waitForAnswer(chatId: string, turnNo: number): Promise<void> {
  const until = Date.now() + ASK_WAIT_MS;
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, ASK_POLL_MS));
    try {
      const turn = await apiJson<ChatTurnView>(`${chatPath(chatId)}/turns/${turnNo}`);
      if (turn.state !== 'waiting') return;
    } catch {
      return; // The page reads the turn itself.
    }
  }
}

/** Sends a turn and waits for its answer; the address to open, at the turn, or with the refusal's code. Never throws. */
async function sendAndWait(chatId: string, turnNo: number, body: SendBody, key: string): Promise<string> {
  let sent: ChatTurnSentResponse;
  try {
    sent = await apiJson<ChatTurnSentResponse>(`${chatPath(chatId)}/turns/${turnNo}/send`, { method: 'POST', body, idempotencyKey: `${key}-send` });
  } catch (error) {
    return chatHref(chatId, { failed: toProblem(error).code }, turnAnchor(turnNo));
  }
  if (sent.state === 'waiting') await waitForAnswer(chatId, sent.turnNo);
  return chatHref(chatId, {}, turnAnchor(sent.turnNo));
}

/** ADR-0020 §7: gives the approval to ask once for this chat. Never with an Idempotency-Key: the API never stores its replies. */
async function approve(body: ApprovalBody): Promise<{ ok: true; consent: AiConsentView } | { ok: false; code: string }> {
  try {
    return { ok: true, consent: await apiJson<AiConsentView>('/v1/ai/consents', { method: 'POST', body }) };
  } catch (error) {
    return { ok: false, code: toProblem(error).code };
  }
}

/**
 * Sends a saved turn the way the person chose. `approve` gives the approval first, at the chat's provider and model;
 * `every_request` opens the turn's preview, which sends nothing until Send: with JavaScript, as a short sheet over the
 * chat (the form carries `checkIn=sheet`, components/ai/AskCheckField.tsx; owner decision 34), and without it, the
 * full page.
 */
async function answerTurn(
  fd: FormData, chatId: string, turnNo: number, how: ReturnType<typeof howOf>, model: { provider: AiProvider; tier: AiTier } | null, key: string,
): Promise<string> {
  switch (how) {
    case 'without_ai':
      return sendAndWait(chatId, turnNo, { withoutAi: true }, key);
    case 'consent': {
      const consentId = field(fd, 'consentId');
      return isId(consentId) ? sendAndWait(chatId, turnNo, { consentId }, key) : chatHref(chatId, { failed: 'consent_required' }, turnAnchor(turnNo));
    }
    case 'approve': {
      if (!model) return chatHref(chatId, { failed: 'consent_required' }, turnAnchor(turnNo));
      const body = approvalBody(fd, chatId, model.provider, model.tier, LIMITS, new Date());
      if (!body.ok) return chatHref(chatId, { failed: 'validation_failed' }, turnAnchor(turnNo));
      // A retry of this form after its first press sent the turn: only open it. Approving again would replace the
      // approval that send is going under, and the job, which reads it again, would be refused.
      try {
        const turn = await apiJson<ChatTurnView>(`${chatPath(chatId)}/turns/${turnNo}`);
        if (sentSinceDrawn(turn, field(fd, 'drawnJob'))) return chatHref(chatId, {}, turnAnchor(turnNo));
      } catch (error) {
        return chatHref(chatId, { failed: toProblem(error).code }, turnAnchor(turnNo));
      }
      const given = await approve(body.body);
      if (!given.ok) return chatHref(chatId, { failed: given.code }, turnAnchor(turnNo));
      // The send's key names the approval: a retry that approved again never reuses a key with another body.
      return sendAndWait(chatId, turnNo, { consentId: given.consent.id }, `${key}-${given.consent.id}`);
    }
    default:
      return field(fd, 'checkIn') === 'sheet' ? checkSheetHref(chatId, turnNo) : previewHref(chatId, turnNo);
  }
}

/**
 * What the API would refuse after the chat exists, asked before: the most capable model for someone whose allowance
 * leaves it out (ADR-0022), and a standing approval that does not cover the provider and model the form sends with (the
 * select can change without JavaScript). Null when neither applies; a refusal in words otherwise.
 */
async function refusedBeforeStart(
  form: { how: string; provider?: AiProvider; tier?: AiTier; consentId?: string }, task: ChatTask = 'ask',
): Promise<ActionState | null> {
  if (form.how === 'without_ai') return null;
  if (form.how === 'consent' && (!form.provider || !form.tier)) return invalid('Choose the provider and model again.');
  if (form.how !== 'consent' && form.tier !== 'top') return null;
  let me: MeResponse;
  let consents: AiConsentsResponse | null;
  try {
    [me, consents] = await Promise.all([
      apiJson<MeResponse>('/v1/me'),
      form.how === 'consent' ? apiJson<AiConsentsResponse>('/v1/ai/consents') : Promise.resolve(null),
    ]);
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  if (form.tier && !mayChooseTier(me.allowed, form.tier)) {
    return invalid('Your AI allowance does not include the most capable model. Choose another model, or “Find only, no AI”.');
  }
  if (consents && !coversNewChat(consents.consents, me.actor.id, form.consentId ?? '', form.provider ?? null, form.tier ?? null, task)) {
    return invalid('Your standing approval does not cover the provider and model chosen, or it waits to be renewed. Choose the model it covers, Ask once, or Ask every time.');
  }
  return null;
}

/**
 * /ask and Start: starts a chat with its first question, then answers it the way the person chose. A refusal before
 * the chat exists stays in the form; after, the chat page says why.
 */
export async function startChatAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  if (modeOf(fd) === 'model') return startWorkChat(fd);
  const parsed = parseStartForm(fd);
  if (!parsed.ok) return invalid(parsed.message);
  const { form } = parsed;
  if (form.how === 'approve') {
    const check = approvalBody(fd, NO_CHAT, form.provider!, form.tier!, LIMITS, new Date());
    if (!check.ok) return invalid(check.message);
  }
  const refused = await refusedBeforeStart(form);
  if (refused) return refused;
  const key = formKeyOf(fd) ?? crypto.randomUUID();
  const withAi = form.how !== 'without_ai' && form.provider && form.tier;
  let created: ChatCreatedResponse;
  try {
    created = await apiJson<ChatCreatedResponse>('/v1/chats', {
      method: 'POST',
      body: {
        message: form.message,
        scope: form.scope,
        ...(form.pinned ? { pinned: form.pinned } : {}),
        ...(withAi ? { provider: form.provider, tier: form.tier } : {}),
      },
      idempotencyKey: `${key}-chat`,
    });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  const model = withAi ? { provider: form.provider!, tier: form.tier! } : null;
  goTo(await answerTurn(fd, created.chatId, created.turnNo, form.how, model, key));
}

/** The chat's message box: saves the next question, then answers it the way the person chose. */
export async function sendMessageAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const chatId = field(fd, 'chatId');
  if (!isId(chatId)) return invalid('The chat is missing. Reload the page.');
  const message = parseMessage(fd);
  if (!message.ok) return invalid(message.message);
  const how = howOf(fd);
  if (!how) return invalid('Choose how POII answers.');
  const model = parseModel(field(fd, 'model'));
  if (modeOf(fd) === 'model') return sendWorkMessage(fd, chatId, message.message, how);
  if (how === 'approve') {
    if (!model) return invalid('Reload the page and try again.');
    const check = approvalBody(fd, chatId, model.provider, model.tier, LIMITS, new Date());
    if (!check.ok) return invalid(check.message);
  }
  const key = formKeyOf(fd) ?? crypto.randomUUID();
  let saved: ChatTurnSavedResponse;
  try {
    saved = await apiJson<ChatTurnSavedResponse>(`${chatPath(chatId)}/turns`, { method: 'POST', body: { message: message.message }, idempotencyKey: `${key}-turn` });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  goTo(await answerTurn(fd, chatId, saved.turnNo, how, model, key));
}

/** Sends a saved turn: Send on its preview ("Ask every time"), or Send for a question not sent or not answered. */
export async function sendTurnAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const chatId = field(fd, 'chatId');
  const turnNo = turnParam(field(fd, 'turnNo'));
  if (!isId(chatId) || !turnNo) return invalid('The question is missing. Reload the page.');
  const how = howOf(fd);
  if (!how) return invalid('Choose how POII answers.');
  const model = parseModel(field(fd, 'model'));
  if (modeOf(fd) === 'model') return sendWorkTurn(fd, chatId, turnNo, how);
  if (how === 'approve') {
    if (!model) return invalid('Reload the page and try again.');
    const check = approvalBody(fd, chatId, model.provider, model.tier, LIMITS, new Date());
    if (!check.ok) return invalid(check.message);
  }
  const key = formKeyOf(fd) ?? crypto.randomUUID();
  const previewId = field(fd, 'previewId');
  if (how === 'every_request' && isId(previewId)) goTo(await sendAndWait(chatId, turnNo, { previewId }, key));
  goTo(await answerTurn(fd, chatId, turnNo, how, model, key));
}

/**
 * ADR-0020 §5: "Propose as candidate". The AI-drafted proposal becomes one candidate, awaiting review, when a person
 * presses; never confirmed. Proposing twice never makes two.
 */
export async function proposeAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const chatId = field(fd, 'chatId');
  const turnNo = turnParam(field(fd, 'turnNo'));
  const proposalNo = Number(field(fd, 'proposalNo'));
  if (!isId(chatId) || !turnNo || !Number.isInteger(proposalNo) || proposalNo < 1 || proposalNo > 5) return invalid('Reload the page and try again.');
  try {
    await apiJson<ChatProposalSavedResponse>(`${chatPath(chatId)}/turns/${turnNo}/proposals/${proposalNo}`, { method: 'POST', body: {} });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  // Back to the page the proposal is on: an earlier page keeps its `before`.
  goTo(chatHref(chatId, { before: beforeParam(field(fd, 'before')), notice: 'ask-proposed' }, `proposal-${turnNo}-${proposalNo}`));
}

/**
 * ADR-0020 §4, "This did not help": the chat switches to the most capable model, which asks for approval again (§7),
 * and the last question goes back into the message box. Nothing is sent.
 */
export async function didNotHelpAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const chatId = field(fd, 'chatId');
  const turnNo = turnParam(field(fd, 'turnNo'));
  if (!isId(chatId) || !turnNo) return invalid('Reload the page and try again.');
  try {
    // ADR-0022: the API would move the chat, then refuse every send at the most capable model to someone whose
    // allowance leaves it out, and nothing moves it back.
    const me = await apiJson<MeResponse>('/v1/me');
    if (!mayChooseTier(me.allowed, 'top')) return invalid('Your AI allowance does not include the most capable model, so the chat stays on its model.');
    await apiJson<ChatUpdatedResponse>(chatPath(chatId), { method: 'PATCH', body: { tier: 'top' } });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  goTo(chatHref(chatId, { again: turnNo, notice: 'ask-top' }, 'ask-message'));
}

// ----- "Work with a model" (ADR-0024 §13) ------------------------------------------------------------------------------

/**
 * Uploads one file the person attached (POST /v1/uploads, its parts, complete; a job of the API's puts it together) and
 * attaches it to the turn (ADR-0024 §6). The API recognises it by its content: a kind it does not take, a passage of a
 * never-send source, too large or one too many is refused, and nothing is sent. Text is attached at once (null); a PDF,
 * an office file or a picture is read by a job first (its id); a refusal gives its code.
 */
async function attachFile(chatId: string, turnNo: number, file: File): Promise<{ refused: string } | { jobId: string } | null> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const upload = await apiJson<UploadView>('/v1/uploads', {
      method: 'POST',
      body: { fileName: (file.name || 'attachment.txt').slice(0, 500), mediaType: (file.type || 'application/octet-stream').slice(0, 200), byteLength: bytes.byteLength },
    });
    for (let i = 0; i < upload.chunkCount; i++) {
      const part = bytes.subarray(i * upload.chunkSize, Math.min(bytes.byteLength, (i + 1) * upload.chunkSize));
      await apiJson<unknown>(`/v1/uploads/${encodeURIComponent(upload.id)}/parts/${i}`, { method: 'PUT', body: part });
    }
    await apiJson<unknown>(`/v1/uploads/${encodeURIComponent(upload.id)}/complete`, { method: 'POST', body: {} });
    const until = Date.now() + UPLOAD_WAIT_MS;
    for (;;) {
      const now = await apiJson<UploadView>(`/v1/uploads/${encodeURIComponent(upload.id)}`);
      if (now.status === 'complete') break;
      if (now.status === 'failed' || now.status === 'cancelled' || Date.now() >= until) return { refused: 'attachment_failed' };
      await new Promise(resolve => setTimeout(resolve, ASK_POLL_MS));
    }
    const reply = await apiJson<ChatAttachmentSavedResponse | ChatAttachmentAcceptedResponse>(`${chatPath(chatId)}/attachments`, {
      method: 'POST', body: { turnNo, uploadId: upload.id },
    });
    return 'jobId' in reply ? { jobId: reply.jobId } : null;
  } catch (error) {
    return { refused: toProblem(error).code };
  }
}

/**
 * Attaches every file the person chose to the turn, in order, then waits (at most ATTACH_READ_WAIT_MS) for the files the
 * API reads first. Where to go instead of sending: the chat with the first refusal (a file refused, or a reading that
 * ended without attaching its file: its refusal, else `attachment_failed`), or the chat while a file is still being
 * read, which says so ("Reading the file…", `reading` in its address). Null when every file is attached.
 */
async function attachAll(chatId: string, turnNo: number, files: readonly File[]): Promise<string | null> {
  const jobs: string[] = [];
  for (const file of files) {
    const done = await attachFile(chatId, turnNo, file);
    if (done && 'refused' in done) return chatHref(chatId, { failed: done.refused, reading: jobs }, turnAnchor(turnNo));
    if (done) jobs.push(done.jobId);
  }
  if (!jobs.length) return null;
  const until = Date.now() + ATTACH_READ_WAIT_MS;
  for (;;) {
    const views = await Promise.all(jobs.map(id => apiJson<JobView>(`/v1/jobs/${encodeURIComponent(id)}`).catch(() => null)));
    const ended = views.find(v => v?.status === 'failed' || v?.status === 'cancelled');
    if (ended) return chatHref(chatId, { failed: attachmentFailureCode(ended.error?.code), reading: jobs }, turnAnchor(turnNo));
    if (views.every(v => v?.status === 'succeeded')) return null;
    if (Date.now() >= until) return chatHref(chatId, { reading: jobs }, turnAnchor(turnNo));
    await new Promise(resolve => setTimeout(resolve, ASK_POLL_MS));
  }
}

/**
 * Sends a turn of this mode and waits for it like any other; a turn that stops to wait for the person's check of what
 * the model asks to read (Ask every time) opens that check.
 */
async function sendWorkAndWait(chatId: string, turnNo: number, body: SendBody, key: string): Promise<string> {
  const href = await sendAndWait(chatId, turnNo, body, key);
  return (await checkPageOf(chatId, turnNo)) ?? href;
}

/** The round check page of a turn that waits for it, or null. */
async function checkPageOf(chatId: string, turnNo: number): Promise<string | null> {
  try {
    const turn = await apiJson<ChatTurnView>(`${chatPath(chatId)}/turns/${turnNo}`);
    const last = turn.work?.rounds[turn.work.rounds.length - 1];
    return turn.state === 'to_check' && last ? roundCheckHref(chatId, turnNo, last.roundNo) : null;
  } catch {
    return null;
  }
}

/**
 * Sends a saved turn of a chat of this mode the way the person chose. Asking once and asking every time open the
 * question's "Check before it is sent" (ADR-0024 §3), which sends nothing by being opened.
 */
async function answerWorkTurn(chatId: string, turnNo: number, how: AskHow, consentId: string, key: string): Promise<string> {
  switch (how) {
    case 'without_ai':
      return sendAndWait(chatId, turnNo, { withoutAi: true }, key);
    case 'consent':
      return isId(consentId) ? sendAndWait(chatId, turnNo, { consentId }, key) : chatHref(chatId, { failed: 'consent_required' }, turnAnchor(turnNo));
    case 'approve':
      return previewHref(chatId, turnNo, 'approve');
    default:
      return previewHref(chatId, turnNo);
  }
}

/** /ask: starts a chat of "Work with a model", attaches its files, then answers it the way the person chose. */
async function startWorkChat(fd: FormData): Promise<ActionState> {
  const parsed = parseWorkStart(fd, WORK_LIMITS);
  if (!parsed.ok) return invalid(parsed.message);
  const form = parsed.value;
  const files = attachedFiles<File>(fd, WORK_LIMITS);
  if (!files.ok) return invalid(files.message);
  const refused = await refusedBeforeStart(form, 'work');
  if (refused) return refused;
  const key = formKeyOf(fd) ?? crypto.randomUUID();
  const withAi = form.how !== 'without_ai' && form.provider && form.tier;
  let created: ChatCreatedResponse;
  try {
    created = await apiJson<ChatCreatedResponse>('/v1/chats', {
      method: 'POST',
      body: {
        mode: 'model',
        message: form.message,
        scope: form.scope,
        ...(form.turnLimitUsd !== null ? { turnLimitUsd: form.turnLimitUsd } : {}),
        ...(form.instructions ? { instructions: form.instructions } : {}),
        ...(withAi ? { provider: form.provider, tier: form.tier } : {}),
      },
      idempotencyKey: `${key}-chat`,
    });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  const notYet = await attachAll(created.chatId, created.turnNo, files.value);
  if (notYet) goTo(notYet);
  goTo(await answerWorkTurn(created.chatId, created.turnNo, form.how, form.consentId ?? '', key));
}

/**
 * Saves "Your own instructions" when the person changed them in the message box (`instructionsWas` is what the box
 * was drawn with). Null when saved or unchanged; a refusal in words otherwise (nothing else is saved then).
 */
async function saveInstructions(fd: FormData, chatId: string): Promise<ActionState | null> {
  const instructions = parseInstructions(fd, WORK_LIMITS.instructionsMaxChars);
  if (!instructions.ok) return invalid(instructions.message);
  if (instructions.value === null || instructions.value === field(fd, 'instructionsWas').replace(/\r\n?/g, '\n')) return null;
  try {
    await apiJson<ChatInstructionsSavedResponse>(`${chatPath(chatId)}/instructions`, { method: 'PUT', body: { text: instructions.value } });
    return null;
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
}

/** The message box of a chat of this mode: its own instructions, the message, the files, then the way the person chose. */
async function sendWorkMessage(fd: FormData, chatId: string, message: string, how: AskHow): Promise<ActionState> {
  const files = attachedFiles<File>(fd, WORK_LIMITS);
  if (!files.ok) return invalid(files.message);
  const instructionsRefused = await saveInstructions(fd, chatId);
  if (instructionsRefused) return instructionsRefused;
  const key = formKeyOf(fd) ?? crypto.randomUUID();
  let saved: ChatTurnSavedResponse;
  try {
    saved = await apiJson<ChatTurnSavedResponse>(`${chatPath(chatId)}/turns`, { method: 'POST', body: { message }, idempotencyKey: `${key}-turn` });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  const notYet = await attachAll(chatId, saved.turnNo, files.value);
  if (notYet) goTo(notYet);
  goTo(await answerWorkTurn(chatId, saved.turnNo, how, field(fd, 'consentId'), key));
}

/** Send for the newest question of a chat of this mode (with files to attach first), or Send on its check page. */
async function sendWorkTurn(fd: FormData, chatId: string, turnNo: number, how: AskHow): Promise<ActionState> {
  const files = attachedFiles<File>(fd, WORK_LIMITS);
  if (!files.ok) return invalid(files.message);
  const key = formKeyOf(fd) ?? crypto.randomUUID();
  const notYet = await attachAll(chatId, turnNo, files.value);
  if (notYet) goTo(notYet);
  const previewId = field(fd, 'previewId');
  if (how === 'every_request' && isId(previewId)) goTo(await sendWorkAndWait(chatId, turnNo, { previewId }, key));
  goTo(await answerWorkTurn(chatId, turnNo, how, field(fd, 'consentId'), key));
}

/**
 * ADR-0024 §3, "Check before it is sent" under "Ask once": approves for this chat (task `work`, the chat's provider and
 * model; its own limit USD 2.00 unless changed, its end 24 hours unless changed; the API adds the chat's scope version and
 * turn limit), then sends the question under it. A second press after the first one sent only opens the question.
 */
export async function approveWorkAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const chatId = field(fd, 'chatId');
  const turnNo = turnParam(field(fd, 'turnNo'));
  if (!isId(chatId) || !turnNo) return invalid('The question is missing. Reload the page.');
  const model = parseModel(field(fd, 'model'));
  if (!model) return invalid('Reload the page and try again.');
  const body = approvalBody(fd, chatId, model.provider, model.tier, LIMITS, new Date(), 'work');
  if (!body.ok) return invalid(body.message);
  const key = formKeyOf(fd) ?? crypto.randomUUID();
  let sentAlready: boolean;
  try {
    sentAlready = sentSinceDrawn(await apiJson<ChatTurnView>(`${chatPath(chatId)}/turns/${turnNo}`), field(fd, 'drawnJob'));
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  if (sentAlready) goTo(chatHref(chatId, {}, turnAnchor(turnNo)));
  const given = await approve(body.body);
  if (!given.ok) return { ok: false, problem: { code: given.code, message: `${failureOpening(given.code)} ${failureWords(given.code)}` } };
  goTo(await sendAndWait(chatId, turnNo, { consentId: given.consent.id }, `${key}-${given.consent.id}`));
}

/**
 * ADR-0024 §3: what the model may read in this chat ("Look in", the earlier chats) and the most one question may cost.
 * A wider scope or a higher limit makes POII ask again before it sends; narrowing never unsends what was read.
 */
export async function setScopeAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const chatId = field(fd, 'chatId');
  if (!isId(chatId)) return invalid('The chat is missing. Reload the page.');
  const scope = parseScope(fd, WORK_LIMITS);
  if (!scope.ok) return invalid(scope.message);
  const limit = parseTurnLimit(field(fd, 'turnLimit'), WORK_LIMITS.turnLimitMaxUsd);
  if (!limit.ok) return invalid(limit.message);
  let saved: ChatScopeSavedResponse;
  let limitChanged = false;
  try {
    saved = await apiJson<ChatScopeSavedResponse>(`${chatPath(chatId)}/scope`, { method: 'PUT', body: scope.value });
    const was = Number(field(fd, 'turnLimitWas'));
    if (limit.value !== null && limit.value !== was) {
      await apiJson<ChatUpdatedResponse>(chatPath(chatId), { method: 'PATCH', body: { turnLimitUsd: limit.value } });
      limitChanged = true;
    }
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  const raised = limitChanged && limit.value !== null && limit.value > Number(field(fd, 'turnLimitWas'));
  const notice = saved.widened || raised ? 'ask-scope-widened' : saved.changed || limitChanged ? 'ask-scope-saved' : 'ask-scope-same';
  goTo(chatHref(chatId, { notice }));
}

/**
 * ADR-0024 §3, the round check of "Ask every time": the person's choice for one step, "Send these" or "Answer without
 * them", naming the exact next request they saw. When it would now be another request (something changed since the
 * page was drawn), nothing is done and the check opens again with what it would send now.
 */
export async function roundChoiceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const chatId = field(fd, 'chatId');
  const turnNo = turnParam(field(fd, 'turnNo'));
  const roundNo = turnParam(field(fd, 'roundNo'));
  const choice = field(fd, 'choice');
  const requestSha256 = field(fd, 'requestSha256');
  if (!isId(chatId) || !turnNo || !roundNo || (choice !== 'send' && choice !== 'without') || !/^[0-9a-f]{64}$/.test(requestSha256)) {
    return invalid('The check is missing. Reload the page.');
  }
  let sent: ChatTurnSentResponse | null = null;
  let refused: string | null = null;
  try {
    sent = await apiJson<ChatTurnSentResponse>(`${chatPath(chatId)}/turns/${turnNo}/rounds/${roundNo}`, {
      method: 'POST',
      body: { choice, requestSha256 },
      idempotencyKey: `${formKeyOf(fd) ?? crypto.randomUUID()}-round`,
    });
  } catch (error) {
    refused = toProblem(error).code;
  }
  if (refused === 'preview_stale') goTo(`${roundCheckHref(chatId, turnNo, roundNo)}?stale=1`);
  if (refused === 'chat_round_not_waiting') goTo(chatHref(chatId, {}, turnAnchor(turnNo)));
  if (refused || !sent) goTo(chatHref(chatId, { failed: refused ?? 'job_failed' }, turnAnchor(turnNo)));
  if (sent.state === 'waiting') await waitForAnswer(chatId, sent.turnNo);
  goTo((await checkPageOf(chatId, turnNo)) ?? chatHref(chatId, {}, turnAnchor(turnNo)));
}
