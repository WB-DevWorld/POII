'use client';

// #20 conversation import: choose the export file, review its conversations, import the selected ones.
// The file is read in the browser (size and JSON check) and sent to the API through server actions.
import { useState, useTransition } from 'react';
import type { ConversationImportResponse, ConversationPreviewResponse } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import type { Problem } from '@/lib/api';
import { useEarlyFiles } from '@/lib/early-files';
import { codeTitle, importOutcomeTerms, importStateTerms, labelOf } from '@/lib/labels';
import { importConversationsAction, previewConversationsAction } from './actions';
import s from './imports.module.css';
import {
  addedSomething, checkExportFile, formatSpan, isSelectable, MAX_SELECTED, NOT_AN_EXPORT_TEXT, notAnExport, parseExportText, STATE_TONE, toggleSelection,
  type NotAnExport,
} from './logic';

const PROVIDER: Record<string, string> = { chatgpt: 'ChatGPT', claude: 'Claude.ai' };

export function ImportConversations() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ConversationPreviewResponse | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<ConversationImportResponse | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notExport, setNotExport] = useState<NotAnExport | null>(null);
  const [neverSendToAi, setNeverSendToAi] = useState(false);
  const [pending, startTransition] = useTransition();

  const choose = async (files: FileList | null) => {
    const chosen = files?.[0] ?? null;
    setFile(null);
    setPreview(null);
    setSelected([]);
    setResult(null);
    setProblem(null);
    setNotExport(null);
    const fileProblem = checkExportFile(chosen);
    if (fileProblem || !chosen) {
      setProblem({ code: 'invalid_input', message: fileProblem ?? 'Choose a file.' });
      return;
    }
    // Another kind of file gets a plain answer and the way it does come in, not a parse error.
    const other = notAnExport(chosen.name);
    if (other) {
      setNotExport(other);
      return;
    }
    const parsed = parseExportText(await chosen.text());
    if (!parsed.ok) {
      setNotExport('other');
      return;
    }
    setFile(chosen);
    const fd = new FormData();
    fd.set('file', chosen);
    startTransition(async () => {
      const state = await previewConversationsAction(fd);
      if (state.ok) setPreview(state.preview);
      else if (state.problem.code === 'unsupported_export') setNotExport('other');
      else setProblem(state.problem);
    });
  };

  const input = useEarlyFiles(choose);

  const onImport = () => {
    if (!file || !selected.length || pending) return;
    const fd = new FormData();
    fd.set('file', file);
    fd.set('conversationIds', JSON.stringify(selected));
    if (neverSendToAi) fd.set('neverSendToAi', 'on');
    setProblem(null);
    startTransition(async () => {
      const state = await importConversationsAction(fd);
      if (state.ok) {
        setResult(state.result);
        setSelected([]);
      } else {
        setProblem(state.problem);
      }
    });
  };

  const conversations = preview?.conversations ?? [];
  const full = selected.length >= MAX_SELECTED;

  return (
    <div className="stack">
      <div className="card">
        <label htmlFor="import-file">Export file (conversations.json)</label>
        <input id="import-file" type="file" accept=".json,application/json" ref={input} onChange={e => choose(e.currentTarget.files)} disabled={pending} data-testid="import-file" />
        <p className="hint">
          Unzip the export from ChatGPT or Claude.ai and choose its <span className="mono">conversations.json</span>, or one of the{' '}
          <span className="mono">conversations-000.json</span>, <span className="mono">conversations-001.json</span> … files a newer
          ChatGPT export splits it into (up to 50 MB). The file is only listed until you import; nothing is stored before that.
        </p>
      </div>

      {notExport ? (
        <p className="notice warn" role="status" data-testid="import-not-export">
          {NOT_AN_EXPORT_TEXT[notExport]}{' '}
          {notExport === 'zip' ? (
            <a href="/imports/library/new">Bring in an export or files</a>
          ) : (
            <a href="/sources/new">Bring in a conversation or document</a>
          )}
        </p>
      ) : null}
      {problem ? <ProblemNotice problem={problem} title="Nothing was imported." /> : null}
      {pending ? <p className="muted" role="status">Working…</p> : null}

      {preview ? (
        <section aria-label="Conversations in the file">
          <h2>
            {preview.conversationCount} conversation{preview.conversationCount === 1 ? '' : 's'} in this {PROVIDER[preview.provider] ?? preview.provider} export
          </h2>
          {conversations.length ? (
            <p className="hint">
              Tick the conversations to import (at most {MAX_SELECTED} at a time). Each becomes one source. Importing a conversation
              POII already holds unchanged does nothing; a changed one is added as a new version.
            </p>
          ) : (
            <p className="notice warn" role="status" data-testid="import-empty">
              POII found no conversations in this file. Check that it is the <span className="mono">conversations.json</span> of the
              export, then choose it again.
            </p>
          )}
          {/* Not a registry (ADR-0023 §6): each conversation leads with its title, then when it took place; how it compares
              with what POII holds is a plain-word tag; the export's own key for it sits under "Technical details". */}
          <ul className={s.conversations} data-testid="import-list">
            {conversations.map((conversation, i) => {
              const checked = selected.includes(conversation.id);
              const selectable = isSelectable(conversation);
              const notes = [
                conversation.unknownTimeCount ? `${conversation.unknownTimeCount} without a time` : '',
                conversation.otherBranchMessageCount ? `${conversation.otherBranchMessageCount} on other branches (not imported)` : '',
                conversation.skippedMessageCount ? `${conversation.skippedMessageCount} system, tool or empty (not imported)` : '',
              ].filter(Boolean);
              return (
                <li key={conversation.id} className={s.conversation} data-testid="import-conversation">
                  <input
                    id={`import-pick-${i}`}
                    type="checkbox"
                    aria-label={`Select ${conversation.title}`}
                    checked={checked}
                    disabled={pending || !selectable || (!checked && full)}
                    onChange={e => setSelected(toggleSelection(conversations, selected, conversation.id, e.target.checked))}
                  />
                  <div className={s.words}>
                    <label className={s.title} htmlFor={`import-pick-${i}`}>
                      {conversation.title}
                    </label>
                    <p className={s.meta}>
                      {formatSpan(conversation.firstMessageAt, conversation.lastMessageAt)} · {conversation.messageCount}{' '}
                      {conversation.messageCount === 1 ? 'message' : 'messages'}
                      {notes.length ? ` · ${notes.join('; ')}` : ''}
                    </p>
                    <p className={s.tags}>
                      <span
                        className={`tag ${STATE_TONE[conversation.importState]}`.trim()}
                        data-code={conversation.importState}
                        title={codeTitle(importStateTerms, conversation.importState)}
                      >
                        {labelOf(importStateTerms, conversation.importState)}
                      </span>
                      {conversation.sourceId ? <a href={`/sources/${conversation.sourceId}/read`}>Read it in POII</a> : null}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
          <TechnicalDetails
            testId="import-technical"
            rows={conversations.map((conversation, i) => [`${i + 1}. ${conversation.title}`, conversation.originKey])}
          />
          <label className="check">
            <input type="checkbox" checked={neverSendToAi} onChange={e => setNeverSendToAi(e.target.checked)} /> Never send to AI
          </label>
          <div className="row actions">
            <button type="button" onClick={onImport} disabled={pending || !selected.length} data-testid="import-submit">
              Import selected ({selected.length})
            </button>
          </div>
        </section>
      ) : null}

      {result ? (
        <section className="card" aria-live="polite" data-testid="import-results">
          <h2>Imported</h2>
          <p className="hint">
            What the assistant said is kept as said by “{result.assistantActor.displayName}”, never by you. No records were made from
            these conversations: open one to read it and mark what matters.
          </p>
          <ul className={s.conversations}>
            {result.results.map(item => (
              <li key={item.originKey} className={s.outcome} data-testid="import-outcome">
                <span className={s.title}>{item.sourceId ? <a href={`/sources/${item.sourceId}/read`}>{item.title}</a> : item.title}</span>
                <span className={s.tags}>
                  <span className={`tag ${addedSomething(item.outcome) ? 'ok' : ''}`.trim()} data-code={item.outcome} title={codeTitle(importOutcomeTerms, item.outcome)}>
                    {labelOf(importOutcomeTerms, item.outcome)}
                  </span>
                  {item.revisionNo && item.revisionNo > 1 ? <span className="tag">Version {item.revisionNo}</span> : null}
                </span>
              </li>
            ))}
          </ul>
          <TechnicalDetails
            testId="import-results-technical"
            rows={result.results.map((item, i) => [`${i + 1}. ${item.title}`, `${item.originKey}${item.sourceId ? ` → source ${item.sourceId}` : ''}`])}
          />
        </section>
      ) : null}
    </div>
  );
}
