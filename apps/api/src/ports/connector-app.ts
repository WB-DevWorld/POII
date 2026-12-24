// ADR-0027: the port through which POII reads a work app. An adapter only reads: no method changes anything in the app.
// It knows nothing of POII's database; modules/connector-apps turns what it reads into sources.
import type { WorkApp, WorkAppSettings } from '@poii/contracts';

export interface ConnectorAppMessage {
  /** As the app names the person or bot. Data, never POII's owner. */
  speaker: string;
  at: Date | null;
  text: string;
}

/** One thing read: an issue, a day or thread of a channel, a file, an e-mail. It becomes one source. */
export interface ConnectorAppItem {
  /** Stable in the app, and unique with the app's name in front: the source's origin key. */
  key: string;
  kind: string;
  title: string;
  /** Where a person opens it in the app, or null. Shown as text. */
  url: string | null;
  /** Facts for the lines above the messages (state, labels …). */
  facts: string[];
  /** Either messages with speakers, or one text kept as it is. */
  content: { messages: ConnectorAppMessage[] } | { text: string };
}

export type ConnectorAppCursor = Record<string, unknown>;

export interface ConnectorAppPage {
  items: ConnectorAppItem[];
  /** Kept once the page's items are saved, and handed back on the next read of the same place. */
  cursor: ConnectorAppCursor;
  /** True while this place has more to read now. */
  more: boolean;
  /** Items seen but not readable as text, or too large. */
  leftOut: number;
}

export interface ConnectorAppReadOptions {
  /** Nothing older is read. */
  readFrom: Date;
  now: Date;
  /** A person asked: a chat day that is not over yet is read too. */
  byPerson: boolean;
}

export interface ConnectorAppSession {
  /** Who the app says the key belongs to. */
  account: string;
  /** The repositories, channels, projects or folders to read, in order. */
  places: string[];
  read(place: string, cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions): Promise<ConnectorAppPage>;
  close(): Promise<void>;
}

export interface ConnectorAppPort {
  readonly app: WorkApp;
  /** Signs in and checks that every place can be read. Throws ConnectorAppProblem when not. */
  open(settings: WorkAppSettings, secret: string): Promise<ConnectorAppSession>;
}

/**
 * A failure in words for people. `refused`: the key or a place was not accepted, and trying again changes nothing.
 * `busy`: the app asked to wait (`retryAt`). `unavailable`: it did not answer as expected. The message never holds the
 * key, or anything the app sent.
 */
export class ConnectorAppProblem extends Error {
  constructor(readonly code: 'refused' | 'busy' | 'unavailable', message: string, readonly retryAt: Date | null = null) {
    super(message);
    this.name = 'ConnectorAppProblem';
  }
}
