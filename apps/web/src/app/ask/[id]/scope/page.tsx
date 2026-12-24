// ADR-0024 §3: what the model may read in a chat of "Work with a model", changed on a page of its own (the "change" of
// the chat's scope line): "Look in" (what is attached or named, one project, one folder, or everything except never-send),
// the files named (cleared to leave one out), the earlier chats, and the most one question may cost. Saving makes a new
// version of the scope; reading more, or a higher limit, makes POII ask again before it sends. Narrowing never unsends
// what the model already read. Only the person who started the chat changes it. A server page: one form post.
import type { Metadata } from 'next';
import {
  CHAT_SCOPE_MAX_CHATS, CHAT_WORK_TURN_LIMIT_MAX_USD, CHAT_WORK_TURN_LIMIT_USD, type ChatDetail, type ChatView, type FolderView, type MeResponse,
  type ProjectView,
} from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AskWorkFields } from '@/components/ai/AskWorkFields';
import { ProblemNotice } from '@/components/ProblemNotice';
import { chatHref, isId } from '@/lib/ai-ask';
import { formatUsd } from '@/lib/ai-spending';
import { lookInGroups, lookInValue } from '@/lib/ai-work';
import { apiTry, query } from '@/lib/api';
import { setScopeAction } from '../../actions';
import s from '../../ask.module.css';

export const metadata: Metadata = { title: 'What the model may read' };

const TITLE = 'What the model may read';

type Params = Promise<{ id: string }>;

export default async function ChatScopePage({ params }: { params: Params }) {
  const { id } = await params;
  const valid = isId(id);
  const [chat, me] = await Promise.all([
    valid ? apiTry<ChatDetail>(`/v1/chats/${encodeURIComponent(id)}${query({ limit: 1 })}`) : null,
    apiTry<MeResponse>('/v1/me'),
  ]);
  const back = valid ? chatHref(id) : '/ask';
  const work = chat?.ok && chat.data.mode === 'model' ? chat.data.work : null;
  const mine = chat?.ok && me.ok && chat.data.createdByActorId === me.data.actor.id;
  if (!chat?.ok || !work || !mine || chat.data.archivedAt) {
    return (
      <section className={s.page} data-testid="ask-scope-page" data-found="false">
        <p className="crumbs"><a href="/ask">Ask POII</a></p>
        <h1>{TITLE}</h1>
        {chat && !chat.ok ? (
          <ProblemNotice problem={chat.problem} title="The chat could not be loaded." />
        ) : (
          <p className="notice warn" role="status">
            {!work ? 'This chat does not work with a model: POII picks what it reads.' : 'Only the person who started this chat changes what it may read, while it is not archived.'}
          </p>
        )}
        <p><a href={back}>Back to the chat</a></p>
      </section>
    );
  }

  const [projects, chats] = await Promise.all([
    apiTry<ProjectView[]>('/v1/projects'),
    apiTry<ChatView[]>(`/v1/chats${query({ mine: '1', limit: 50 })}`),
  ]);
  const live = projects.ok ? projects.data.filter(p => !p.archivedAt).slice(0, 50) : [];
  const folderLists = await Promise.all(live.map(p => apiTry<FolderView[]>(`/v1/projects/${encodeURIComponent(p.id)}/folders`)));
  const folders = new Map(live.map((p, i) => {
    const list = folderLists[i]!;
    return [p.id, list.ok ? list.data : []] as const;
  }));
  const scope = work.scope.scope;
  const named = work.scope.items.filter(i => i.kind === 'source').map(i => ({ id: i.id, title: i.title ?? 'A file that is no longer there' }));
  const namedChats = scope.chats.kind === 'named' ? scope.chats.chatIds : [];
  const own = chats.ok ? chats.data.filter(c => c.id !== id && !c.archivedAt).map(c => ({ id: c.id, title: c.title })) : [];
  // A chat named before but not among the newest fifty is still offered, so saving keeps it.
  for (const item of work.scope.items) {
    if (item.kind === 'chat' && !own.some(c => c.id === item.id)) own.push({ id: item.id, title: item.title ?? 'A chat that is no longer there' });
  }
  const turnLimit = chat.data.turnLimitUsd ?? CHAT_WORK_TURN_LIMIT_USD;

  return (
    <section className={s.page} data-testid="ask-scope-page" data-found="true">
      <p className="crumbs">
        <a href="/ask">Ask POII</a> / <a href={back}>{chat.data.title}</a>
      </p>
      <h1>{TITLE}</h1>
      <p className="lede">
        What the model may ask POII to read in this chat, and the most one question may cost. Files attached in this chat are always included.
        Anything marked never send to AI is never read, also when the model asks for it.
      </p>
      <ActionForm action={setScopeAction} aria-label="What the model may read in this chat" testId="ask-scope-form" className={`card ${s.box}`}>
        <input type="hidden" name="chatId" value={id} />
        <input type="hidden" name="turnLimitWas" value={turnLimit} />
        <AskWorkFields
          idPrefix="ask-scope"
          lookIn={{ groups: lookInGroups(live, folders), selected: lookInValue(scope.files), named, editable: true }}
          chats={{ own, kind: scope.chats.kind, named: namedChats, max: CHAT_SCOPE_MAX_CHATS }}
          attach={null}
          instructions={null}
          turnLimit={{ value: turnLimit.toFixed(2), max: formatUsd(CHAT_WORK_TURN_LIMIT_MAX_USD) }}
        />
        <p className="hint" data-testid="ask-scope-narrowing">
          Reading more than before, or a higher limit, makes POII ask you again before it sends. Narrowing does not unsend: what the model already
          read stays in the chat and is sent again with later questions. To stop sending something this chat already read, mark it never send to
          AI, or start a new chat.
        </p>
        <div className={s.send}>
          <SubmitButton>Save</SubmitButton>
        </div>
      </ActionForm>
      <p>
        <a href={back}>Back to the chat</a>
      </p>
    </section>
  );
}
