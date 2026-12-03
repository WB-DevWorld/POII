// Whose copies a device may keep (ADR-0015 §10, offline reading). The key names the workspace and the person signed
// in, hashed so the device's store holds no ids of its own. The root layout hands it to the service worker on every
// page (lib/service-worker.ts), the copies carry it (app/offline/source|record/[id]) and the check compares it
// (app/offline/check): when it differs from the store's, the worker drops every copy before keeping a new one.
import { createHash } from 'node:crypto';
import { currentMe } from './me';

export function personKey(workspaceId: string, actorId: string): string {
  return createHash('sha256').update(`poii-offline-person:${workspaceId}:${actorId}`).digest('hex').slice(0, 32);
}

/** The key of whoever is signed in; undefined when nobody is or the API cannot say (then nothing is dropped). */
export async function offlinePerson(): Promise<string | undefined> {
  const me = await currentMe();
  return me ? personKey(me.workspace.id, me.actor.id) : undefined;
}
