// Work apps (/settings/connector-apps, ADR-0027): the owner connects GitHub, Slack, Jira, Google Drive or a mailbox, and
// POII reads them into sources. This file holds that page's words, form fields and checks, pure so they are unit tested
// (test/work-apps.test.ts). The API decides everything that matters (who may, what a key opens, what is read):
// apps/api/src/modules/connector-apps. A key goes from the form to the API and is never put back into a form or shown.
import type { CreateWorkAppRequest, WorkApp, WorkAppSettings, WorkAppView } from '@poii/contracts';
import type { Problem } from './api';

/** One field of an app's form. `list`: one per line. */
export type WorkAppField = { name: string; label: string; hint: string; list?: boolean; placeholder?: string; type?: 'email' };
export type WorkAppGuide = {
  /** What is read. */
  reads: string;
  /** How to get the key, one step each. */
  steps: string[];
  fields: WorkAppField[];
  /** The key's own name in that app. */
  key: string;
  /** A key that is a whole file is pasted into a large field. */
  keyIsFile?: boolean;
};

export const WORK_APP_GUIDES: Record<WorkApp, WorkAppGuide> = {
  github: {
    reads: 'Issues and pull requests with their comments, one source each. Not the code.',
    steps: [
      'In GitHub, open Settings, Developer settings, Personal access tokens, Fine-grained tokens, and generate a new token.',
      'Under Repository access choose “Only select repositories” and pick them.',
      'Under Permissions give Issues and Pull requests “Read-only”. Nothing else is needed.',
      'Copy the token and paste it below. GitHub shows it once.',
    ],
    fields: [{ name: 'repositories', label: 'Repositories', hint: 'As owner/name, one per line.', list: true, placeholder: 'acme/shop' }],
    key: 'Personal access token',
  },
  slack: {
    reads: 'Messages of the channels you name, with their threads. Direct messages are not read. A new reply is found for 14 days after its thread began.',
    steps: [
      'Go to api.slack.com/apps and create an app “From scratch” in your own workspace.',
      'Under OAuth & Permissions add these Bot Token Scopes: channels:history, channels:read, groups:history, groups:read, users:read.',
      'Install the app to the workspace and copy the Bot User OAuth Token. It starts with xoxb-.',
      'In each channel to read, invite the app: type /invite and its name.',
    ],
    fields: [{ name: 'channels', label: 'Channel IDs', hint: 'One per line. In Slack, open the channel’s details: the ID is at the bottom.', list: true, placeholder: 'C0123456789' }],
    key: 'Bot token',
  },
  jira: {
    reads: 'Issues with their description and comments, one source each. Jira Cloud only.',
    steps: [
      'Go to id.atlassian.com, Security, API tokens, and create a token. It works for one year at most.',
      'Copy it and paste it below, with the e-mail address of the account it belongs to.',
      'POII reads what that account may see in the projects you name.',
    ],
    fields: [
      { name: 'site', label: 'Site', hint: 'The part before .atlassian.net.', placeholder: 'acme' },
      { name: 'email', label: 'Account e-mail', hint: 'The account the token belongs to.', type: 'email' },
      { name: 'projects', label: 'Project keys', hint: 'One per line; the key is the start of an issue’s number.', list: true, placeholder: 'SHOP' },
    ],
    key: 'API token',
  },
  google_drive: {
    reads: 'Google Docs, the first sheet of Google Sheets, Slides, and text files shared with the service account. PDF and Office files are left out and counted.',
    steps: [
      'In Google Cloud (console.cloud.google.com) create a project and switch on the Google Drive API.',
      'Under IAM & Admin, Service Accounts, create a service account. It needs no role.',
      'On the account’s Keys tab add a key of type JSON. A file downloads; open it and paste all of it below.',
      'In Google Drive, share each folder to read with the service account’s e-mail address, as Viewer.',
    ],
    fields: [],
    key: 'Service account key file',
    keyIsFile: true,
  },
  email: {
    reads: 'The messages in the folders you name, without attachments. POII never marks, moves, deletes or sends any.',
    steps: [
      'Make a folder or Gmail label, such as POII, and put only the mail POII should read in it.',
      'Make an app password with your mail provider. Gmail: myaccount.google.com/apppasswords, with 2-Step Verification on.',
      'Microsoft 365 mailboxes usually refuse passwords for this, so they usually cannot be connected.',
    ],
    fields: [
      { name: 'host', label: 'IMAP server', hint: 'Gmail’s is imap.gmail.com.', placeholder: 'imap.gmail.com' },
      { name: 'user', label: 'User name', hint: 'Usually the whole e-mail address.' },
      { name: 'folders', label: 'Folders', hint: 'One per line. In Gmail a label is a folder.', list: true, placeholder: 'POII' },
    ],
    key: 'App password',
  },
};

export const WORK_APPS = Object.keys(WORK_APP_GUIDES) as WorkApp[];
export const isWorkApp = (value: unknown): value is WorkApp => (WORK_APPS as unknown[]).includes(value);

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const lines = (typed: string) => [...new Set(typed.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];

/** What the form sends; the API fills in the rest. */
export type ConnectBody = Pick<CreateWorkAppRequest, 'name' | 'settings' | 'secret' | 'aiAllowed' | 'background'> & { everyMinutes?: 60 | 360 | 1440 };

type Parsed<T> = { ok: true; body: T } | { ok: false; problem: Problem };
const refuse = (message: string): { ok: false; problem: Problem } => ({ ok: false, problem: { code: 'invalid_input', message } });

/** Where to read, from the fields of the app's form. Whether each value has the right form is the API's to say (`issues`). */
export function parseSettings(app: WorkApp, fd: FormData): Parsed<WorkAppSettings> {
  const typed = Object.fromEntries(WORK_APP_GUIDES[app].fields.map(f => {
    const value = text(fd, f.name);
    return [f.name, f.list ? lines(value) : f.name === 'site' || f.name === 'host' ? value.toLowerCase() : value];
  }));
  for (const f of WORK_APP_GUIDES[app].fields) if (!typed[f.name]?.length) return refuse(`Fill in “${f.label}”.`);
  return { ok: true, body: { app, ...typed } as WorkAppSettings };
}

/** The body of POST /v1/connector-apps, from the form. The choice about AI has no default on the form. */
export function parseConnect(fd: FormData): Parsed<ConnectBody> {
  const app = fd.get('app');
  if (!isWorkApp(app)) return refuse('Choose an app to connect.');
  const name = text(fd, 'name');
  if (!name || name.length > 100) return refuse('Give the connection a name of at most 100 characters.');
  const settings = parseSettings(app, fd);
  if (!settings.ok) return settings;
  const secret = text(fd, 'secret');
  if (!secret) return refuse(`Paste the ${WORK_APP_GUIDES[app].key.toLowerCase()}.`);
  const ai = fd.get('ai');
  if (ai !== 'never' && ai !== 'allowed') return refuse('Choose whether what it brings in may be sent to AI.');
  return { ok: true, body: { name, settings: settings.body, secret, aiAllowed: ai === 'allowed', ...parseSchedule(fd) } };
}

/** `every`: "off", or the minutes between two readings. */
export function parseSchedule(fd: FormData): { background: boolean; everyMinutes?: 60 | 360 | 1440 } {
  const every = fd.get('every');
  return every === '60' ? { background: true, everyMinutes: 60 } : every === '360' ? { background: true, everyMinutes: 360 }
    : every === '1440' ? { background: true, everyMinutes: 1440 } : { background: false };
}
export const SCHEDULES: { value: string; label: string }[] = [
  { value: 'off', label: 'Only when I ask' }, { value: '1440', label: 'Every day' }, { value: '360', label: 'Every 6 hours' }, { value: '60', label: 'Every hour' },
];
export const scheduleOf = (view: Pick<WorkAppView, 'background' | 'everyMinutes'>) => (view.background ? String(view.everyMinutes) : 'off');

/** The value of one field of a connection, as its form shows it. */
export function fieldValue(settings: WorkAppSettings, name: string): string {
  const value = (settings as unknown as Record<string, unknown>)[name];
  return Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : '';
}

/** Where it reads, in one line. */
export function placesText(settings: WorkAppSettings): string {
  switch (settings.app) {
    case 'github': return settings.repositories.join(', ');
    case 'slack': return settings.channels.join(', ');
    case 'jira': return `${settings.projects.join(', ')} at ${settings.site}.atlassian.net`;
    case 'google_drive': return 'Everything shared with the service account';
    case 'email': return `${settings.folders.join(', ')} at ${settings.host}`;
  }
}

export function totalsText({ added, revised, leftOut }: WorkAppView['totals']): string {
  const parts = [`${added} ${added === 1 ? 'source' : 'sources'} brought in`];
  if (revised) parts.push(`${revised} ${revised === 1 ? 'change' : 'changes'} added to them`);
  if (leftOut) parts.push(`${leftOut} left out`);
  return parts.join(', ');
}

/** The API's refusals in this page's words. */
export function workAppProblem(problem: Problem): Problem {
  if (problem.code === 'role_not_allowed') return { ...problem, message: 'Only the owner connects work apps, reads them and disconnects them.' };
  if (problem.status === 404) return { ...problem, message: 'That connection is not there any more, or work apps are switched off now.' };
  return problem;
}
