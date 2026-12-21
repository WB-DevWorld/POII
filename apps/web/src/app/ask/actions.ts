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
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, type AiConsentsResponse, type AiConsentView, type AiProvider, type AiTier,
  type ChatCreatedResponse, type ChatProposalSavedResponse, type ChatTurnSavedResponse, type ChatTurnSentResponse, type ChatTurnView,
  type ChatUpdatedResponse, type MeResponse,
} from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import {
  approvalBody, ASK_POLL_MS, ASK_WAIT_MS, beforeParam, chatHref, checkSheetHref, coversNewChat, formKeyOf, howOf, isId, mayChooseTier, parseMessage,
  parseModel, parseStartForm, previewHref, sentSinceDrawn, turnAnchor, turnParam, type ApprovalBody,
} from '@/lib/ai-ask';
import { apiJson, toProblem } from '@/lib/api';

const LIMITS = { expiryHours: AI_CONSENT_EXPIRY_HOURS, maxCeilingUsd: AI_CONSENT_MAX_CEILING_USD };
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
async function refusedBeforeStart(form: { how: string; provider?: AiProvider; tier?: AiTier; consentId?: string }): Promise<ActionState | null> {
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
  if (consents && !coversNewChat(consents.consents, me.actor.id, form.consentId ?? '', form.provider ?? null, form.tier ?? null)) {
    return invalid('Your standing approval does not cover the provider and model chosen, or it waits to be renewed. Choose the model it covers, Ask once, or Ask every time.');
  }
  return null;
}

/**
 * /ask and Start: starts a chat with its first question, then answers it the way the person chose. A refusal before
 * the chat exists stays in the form; after, the chat page says why.
 */
export async function startChatAction(_state: ActionState, fd: FormData): Promise<ActionState> {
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
