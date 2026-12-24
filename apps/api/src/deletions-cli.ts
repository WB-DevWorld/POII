// After a restore (docs/runbooks/deletions-list.md): `node dist/deletions-cli.js` prints the deletions and never-send
// marks that the list beside the backups holds and the database does not; `--do <number>` does them, when the number is
// the one it finds. Reads the same environment as the API. Exits 1 when anything is left or refused.
import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { createApp } from './app.module.js';
import { newId } from './common/util.js';
import { config } from './config.js';
import { OrganiseService } from './modules/organise/organise.service.js';
import { RecordsService } from './modules/records/records.service.js';
import { SourcesService } from './modules/sources/sources.service.js';
import { backupContext } from './ops/backup-runner.js';
import { readList } from './ops/deletions-list.js';
import { redo, stillToDo, type ToRedo } from './ops/deletions-redo.js';
import { backupSettings, createBackupTarget } from './ops/ops-config.js';

const WORDS: Record<ToRedo['what'], string> = {
  delete_record: 'Delete record', delete_source: 'Delete source', never_send_project: 'Never-send project', never_send_source: 'Never send to AI: source',
};
const line = (item: ToRedo) => `${WORDS[item.what]} ${item.target} (first done ${item.at})`;

/** Answers the exit code. */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, print: (text: string) => void = console.info): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { do: { type: 'string' } } });
  if (values.do !== undefined && !/^[1-9][0-9]*$/.test(values.do)) throw new Error('--do takes the number that the command without it printed');
  const { module, db, shutdown } = createApp(config(env));
  const app = await NestFactory.createApplicationContext(module, { logger: ['error'] });
  try {
    const base = await backupContext(db, newId());
    const ctx = { ...base, requestId: `deletions-redo-${newId()}` };
    const list = await readList(createBackupTarget(backupSettings(env)), ctx.workspace.id);
    // An empty list is more likely a wrong target, or a list never switched on, than a workspace where nothing was deleted.
    if (!list.length) print('The list is empty: nothing was ever listed for this workspace at this backup target. Do not take this as "nothing to do".');
    const items = await stillToDo(db, ctx.workspace.id, list);
    for (const item of items) print(line(item));
    if (list.length) print(`The list holds ${list.length} changes, the last of ${list[list.length - 1]!.at}.`);
    if (values.do === undefined) {
      print(`Still to do: ${items.length}`);
      return list.length && !items.length ? 0 : 1;
    }
    if (Number(values.do) !== items.length) {
      print(`Nothing was changed: --do ${values.do} is not the number still to do, ${items.length}.`);
      return 1;
    }
    const { done, needsPerson } = await redo(ctx, { sources: app.get(SourcesService), records: app.get(RecordsService), organise: app.get(OrganiseService) }, items);
    for (const item of needsPerson) print(`needs a person: ${line(item)}: ${item.reason}`);
    print(`Done: ${done.length}. Still to do: ${(await stillToDo(db, ctx.workspace.id, list)).length}`);
    return needsPerson.length ? 1 : 0;
  } finally {
    await app.close();
    await shutdown();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
