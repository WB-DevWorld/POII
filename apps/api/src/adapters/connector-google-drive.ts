// ADR-0027: files shared with a Google service account, through the Drive API v3 and the account's key file. What is
// shared with the account's address is what POII reads, and nothing else: sharing a folder in Drive is the choice, and
// taking the share away ends it. Google Docs come as Markdown, Slides as text, Sheets as CSV (the first sheet, which is
// all that Google's CSV export gives), text files as they are. PDF, office files and pictures are left out and counted.
import type { WorkAppSettings } from '@poii/contracts';
import { importPKCS8, SignJWT } from 'jose';
import {
  ConnectorAppProblem, type ConnectorAppCursor, type ConnectorAppItem, type ConnectorAppPage, type ConnectorAppPort, type ConnectorAppReadOptions,
  type ConnectorAppSession,
} from '../ports/connector-app.js';
import { ConnectorHttp, type FetchLike, type HttpAnswer } from './connector-http.js';

const API = 'https://www.googleapis.com';
const TOKENS = 'https://oauth2.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FILES_PER_PAGE = 20;
/** Larger text files are left out, as Google's own export stops at 10 MB. */
const MAX_FILE_BYTES = 5_000_000;
const FILE_FIELDS = 'id,name,mimeType,modifiedTime,size,webViewLink,trashed';
const FOLDER = 'application/vnd.google-apps.folder';
const EXPORTS: Record<string, { as: string; words: string }> = {
  'application/vnd.google-apps.document': { as: 'text/markdown', words: 'document' },
  'application/vnd.google-apps.presentation': { as: 'text/plain', words: 'presentation' },
  'application/vnd.google-apps.spreadsheet': { as: 'text/csv', words: 'spreadsheet, first sheet' },
};
const isText = (type: string) => /^text\/[a-z0-9.+-]+$/i.test(type) || type === 'application/json';

interface DriveFile { id: string; name: string; mimeType: string; modifiedTime?: string; size?: string; webViewLink?: string; trashed?: boolean }

export class GoogleDriveConnectorApp implements ConnectorAppPort {
  readonly app = 'google_drive' as const;
  constructor(private readonly fetcher?: FetchLike) {}

  async open(settings: WorkAppSettings, secret: string): Promise<ConnectorAppSession> {
    if (settings.app !== 'google_drive') throw new Error('Not Google Drive settings');
    const session = new DriveSession(new ConnectorHttp('Google Drive', this.fetcher), keyFile(secret));
    await session.check();
    return session;
  }
}

function keyFile(secret: string): { email: string; key: string } {
  try {
    const file = JSON.parse(secret) as Record<string, unknown>;
    // The file also names a token address; it is ignored, and Google's own is always used.
    if (file.type === 'service_account' && typeof file.client_email === 'string' && typeof file.private_key === 'string') {
      return { email: file.client_email, key: file.private_key };
    }
  } catch {
    // Said below, without repeating anything of the file.
  }
  throw new ConnectorAppProblem('refused', 'This is not a service account key file. Paste the whole JSON file that Google Cloud downloaded.');
}

class DriveSession implements ConnectorAppSession {
  readonly account: string;
  readonly places = ['shared'];
  private token: { value: string; until: number } | null = null;

  constructor(private readonly http: ConnectorHttp, private readonly file: { email: string; key: string }) {
    this.account = file.email;
  }

  private async bearer(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    let assertion: string;
    try {
      assertion = await new SignJWT({ scope: SCOPE }).setProtectedHeader({ alg: 'RS256', typ: 'JWT' }).setIssuer(this.file.email)
        .setAudience(`${TOKENS}/token`).setIssuedAt().setExpirationTime('1h').sign(await importPKCS8(this.file.key, 'RS256'));
    } catch {
      throw new ConnectorAppProblem('refused', 'The private key in the service account file cannot be used. Download a new key file.');
    }
    const answer = await this.http.send(TOKENS, '/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    if (answer.status !== 200) throw new ConnectorAppProblem('refused', 'Google did not accept the service account key. It may have been deleted: make a new one and enter it here.');
    const body = answer.json<{ access_token?: string; expires_in?: number }>();
    if (!body.access_token) throw this.http.unavailable();
    this.token = { value: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  private async get(path: string, query: Record<string, string | number | boolean | undefined>): Promise<HttpAnswer> {
    return this.http.send(API, `/drive/v3${path}`, { query, headers: { authorization: `Bearer ${await this.bearer()}` } });
  }

  async check(): Promise<void> {
    const answer = await this.get('/files', { pageSize: 1, fields: 'files(id)' });
    if (answer.status !== 200) throw new ConnectorAppProblem('refused', 'Google did not let the service account use Drive. Switch on the Google Drive API in its Google Cloud project.');
  }

  async read(_place: string, cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions): Promise<ConnectorAppPage> {
    return typeof cursor?.changes === 'string' ? this.changes(cursor.changes) : this.first(cursor, options);
  }

  /** The first reading lists what is shared; from then on Drive says what changed, newly shared old files included. */
  private async first(cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions): Promise<ConnectorAppPage> {
    let start = typeof cursor?.start === 'string' ? cursor.start : null;
    const pageToken = start && typeof cursor?.page === 'string' ? cursor.page : undefined;
    if (!start) {
      const answer = await this.get('/changes/startPageToken', { supportsAllDrives: true });
      start = answer.status === 200 ? answer.json<{ startPageToken?: string }>().startPageToken ?? null : null;
      if (!start) throw this.http.unavailable();
    }
    const answer = await this.get('/files', {
      q: `trashed = false and mimeType != '${FOLDER}' and modifiedTime >= '${options.readFrom.toISOString()}'`,
      corpora: 'allDrives', includeItemsFromAllDrives: true, supportsAllDrives: true, orderBy: 'modifiedTime', pageSize: FILES_PER_PAGE,
      fields: `nextPageToken,files(${FILE_FIELDS})`, pageToken,
    });
    // A place in the list that ran out starts again; what was read already is found unchanged.
    if (answer.status === 400 && pageToken) return { items: [], cursor: { start }, more: true, leftOut: 0 };
    if (answer.status !== 200) throw this.http.unavailable('did not list the files');
    const body = answer.json<{ files?: DriveFile[]; nextPageToken?: string }>();
    const read = await this.items(body.files ?? []);
    return { ...read, cursor: body.nextPageToken ? { start, page: body.nextPageToken } : { changes: start }, more: body.nextPageToken !== undefined };
  }

  private async changes(token: string): Promise<ConnectorAppPage> {
    const answer = await this.get('/changes', {
      pageToken: token, pageSize: FILES_PER_PAGE, includeRemoved: false, includeItemsFromAllDrives: true, supportsAllDrives: true,
      fields: `nextPageToken,newStartPageToken,changes(removed,file(${FILE_FIELDS}))`,
    });
    if (answer.status !== 200) throw this.http.unavailable('did not say what changed');
    const body = answer.json<{ changes?: Array<{ removed?: boolean; file?: DriveFile }>; nextPageToken?: string; newStartPageToken?: string }>();
    const files = (body.changes ?? []).flatMap(c => (c.file && !c.removed && !c.file.trashed && c.file.mimeType !== FOLDER ? [c.file] : []));
    const read = await this.items(files);
    return { ...read, cursor: { changes: body.nextPageToken ?? body.newStartPageToken ?? token }, more: body.nextPageToken !== undefined };
  }

  private async items(files: DriveFile[]): Promise<{ items: ConnectorAppItem[]; leftOut: number }> {
    const items: ConnectorAppItem[] = [];
    for (const file of files) {
      const text = await this.text(file);
      if (!text?.trim()) continue;
      items.push({
        key: `google_drive:${file.id}`, kind: 'file', title: EXPORTS[file.mimeType]?.words.includes('first sheet') ? `${file.name} (first sheet)` : file.name,
        url: file.webViewLink ?? null, facts: [], content: { text },
      });
    }
    return { items, leftOut: files.length - items.length };
  }

  /** The file's text; null when it is not text, is too large, or is no longer shared. */
  private async text(file: DriveFile): Promise<string | null> {
    const id = encodeURIComponent(file.id);
    const exported = EXPORTS[file.mimeType];
    if (!exported && (!isText(file.mimeType) || Number(file.size ?? 0) > MAX_FILE_BYTES)) return null;
    const answer = exported
      ? await this.get(`/files/${id}/export`, { mimeType: exported.as })
      : await this.get(`/files/${id}`, { alt: 'media', supportsAllDrives: true });
    if (answer.status === 200) return answer.text.replace(/^\uFEFF/, '');
    if (answer.status === 403 || answer.status === 404) return null;
    throw this.http.unavailable('did not send a file');
  }

  async close(): Promise<void> {}
}
