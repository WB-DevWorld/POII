// ADR-0027: the text a work-app item is stored as. Pure. Messages use the conversation importer's layout
// (domain/conversation-import/render.ts), every message line quoted with "> ", so nothing written in an app can forge a
// speaker or a header, and the Reader shows who wrote what. A file is stored as it is.
import type { WorkApp } from '@poii/contracts';
import type { ConnectorAppItem } from '../ports/connector-app.js';

export const WORK_APP_IMPORTED_FROM = 'work-app';
export const WORK_APP_NAMES: Record<WorkApp, string> = { github: 'GitHub', slack: 'Slack', jira: 'Jira', google_drive: 'Google Drive', email: 'E-mail' };
/** Longer texts are cut here, and say so. */
export const WORK_APP_MAX_CHARS = 2_000_000;
const CUT = '(POII cut this text here because it is very long. The rest is only in the app.)';

/** One line of at most `max` characters, without control characters. */
export const oneLine = (text: string, max: number): string => wellFormed(clean(text).replace(/[\s\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, max));
const clean = (text: string) => wellFormed(text.replaceAll('\u0000', '').replace(/\r\n?/g, '\n'));
/** Half a character (a lone surrogate) cannot be stored as UTF-8: it becomes the replacement character. */
function wellFormed(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}
const quote = (text: string) => clean(text).split('\n').map(line => (line ? `> ${line}` : '>')).join('\n');

/** Text at most `max` characters long, never ending inside a character. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max;
  return text.slice(0, end);
}

export function renderConnectorAppItem(app: WorkApp, item: ConnectorAppItem): { title: string; content: string } {
  const title = oneLine(item.title, 400) || 'Untitled';
  if ('text' in item.content) {
    const text = clean(item.content.text);
    return { title, content: text.length > WORK_APP_MAX_CHARS ? `${cut(text, WORK_APP_MAX_CHARS)}\n\n${CUT}\n` : text };
  }
  const facts = item.facts.map(fact => oneLine(fact, 2_000)).filter(Boolean);
  let content = `# ${title}\n\nRead from ${WORK_APP_NAMES[app]} by POII.${facts.length ? ` ${facts.join(' ')}` : ''}${item.url ? ` Address: ${oneLine(item.url, 1_000)}` : ''}\n`;
  let index = 0;
  for (const message of item.content.messages) {
    const at = message.at && !Number.isNaN(message.at.getTime()) ? message.at.toISOString() : 'time unknown';
    const header = `\n### Message ${++index} · user · ${oneLine(message.speaker, 200) || 'someone'} · ${at}\n\n`;
    const room = WORK_APP_MAX_CHARS - content.length - header.length;
    const body = quote(message.text);
    if (body.length > room) {
      content += `${header}${cut(body, Math.max(room, 1))}\n>\n> ${CUT}\n`;
      break;
    }
    content += `${header}${body}\n`;
  }
  return { title, content };
}
