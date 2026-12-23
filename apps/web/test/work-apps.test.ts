import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkApp, WorkAppSettings } from '@poii/contracts';
import { whereFrom } from '../src/lib/files';
import { fieldValue, parseConnect, parseSchedule, parseSettings, placesText, scheduleOf, totalsText, WORK_APP_GUIDES, WORK_APPS, workAppProblem } from '../src/lib/work-apps';

// The words and form checks of /settings/connector-apps (ADR-0027). The API's own rules: apps/api/test/connector-apps.*.test.ts.

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [name, value] of Object.entries(values)) fd.set(name, value);
  return fd;
};
const FILLED: Record<WorkApp, Record<string, string>> = {
  github: { repositories: ' acme/shop \n\nacme/web\r\nacme/shop' },
  slack: { channels: 'C0123456789' },
  jira: { site: 'Acme', email: 'a@acme.test', projects: 'SHOP\nWEB' },
  google_drive: {},
  email: { host: 'IMAP.gmail.com', user: 'a@acme.test', folders: 'POII' },
};
const parsedSettings = (app: WorkApp): WorkAppSettings => {
  const parsed = parseSettings(app, form(FILLED[app]));
  assert.ok(parsed.ok, app);
  return parsed.body;
};

test('every app: its form gives the request, and its values come back into the form', () => {
  for (const app of WORK_APPS) {
    const parsed = parseConnect(form({ app, name: ' Mine ', secret: ' s ', ai: 'never', every: 'off', ...FILLED[app] }));
    assert.ok(parsed.ok, app);
    assert.deepEqual([parsed.body.name, parsed.body.secret, parsed.body.aiAllowed, parsed.body.background], ['Mine', 's', false, false], app);
    for (const field of WORK_APP_GUIDES[app].fields) assert.ok(fieldValue(parsed.body.settings, field.name), `${app}.${field.name}`);
    assert.ok(WORK_APP_GUIDES[app].steps.length > 1);
  }
  assert.deepEqual(parsedSettings('github'), { app: 'github', repositories: ['acme/shop', 'acme/web'] });
});

test('AI has no default: without a choice nothing is connected; the key and every place are needed', () => {
  const good = { app: 'github', name: 'x', secret: 's', repositories: 'acme/shop', ai: 'allowed', every: '60' };
  const parsed = parseConnect(form(good));
  assert.ok(parsed.ok && parsed.body.aiAllowed && parsed.body.background && parsed.body.everyMinutes === 60);
  for (const [name, value, words] of [
    ['ai', '', /sent to AI/], ['secret', ' ', /access token/], ['repositories', ' \n', /Repositories/], ['name', '', /name/], ['app', 'notion', /Choose an app/],
  ] as const) {
    const refused = parseConnect(form({ ...good, [name]: value }));
    assert.ok(!refused.ok && words.test(refused.problem.message), name);
  }
});

test('when it reads, where, and what it brought in, in plain words', () => {
  assert.deepEqual(parseSchedule(form({ every: 'off' })), { background: false });
  assert.deepEqual(parseSchedule(form({ every: '7' })), { background: false });
  assert.equal(scheduleOf({ background: true, everyMinutes: 360 }), '360');
  assert.equal(scheduleOf({ background: false, everyMinutes: 360 }), 'off');
  assert.equal(placesText(parsedSettings('jira')), 'SHOP, WEB at acme.atlassian.net');
  assert.equal(placesText(parsedSettings('email')), 'POII at imap.gmail.com');
  assert.equal(totalsText({ added: 1, revised: 0, unchanged: 9, leftOut: 0 }), '1 source brought in');
  assert.equal(totalsText({ added: 2, revised: 1, unchanged: 0, leftOut: 3 }), '2 sources brought in, 1 change added to them, 3 left out');
});

test('where a source came from, and refusals', () => {
  const origin = { importedFrom: 'work-app', app: 'slack', connectionName: 'Team' };
  assert.equal(whereFrom({ kind: 'import', origin }), 'Read from Slack, by the connection “Team”');
  assert.equal(whereFrom({ kind: 'import', origin: { importedFrom: 'work-app', app: 'toString' } }), 'Read from a work app');
  assert.match(workAppProblem({ code: 'role_not_allowed', message: 'x', status: 403 }).message, /Only the owner/);
  assert.match(workAppProblem({ code: 'not_found', message: 'x', status: 404 }).message, /not there any more/);
  const refused = { code: 'work_app_refused', message: 'GitHub did not accept the token.', status: 400 };
  assert.equal(workAppProblem(refused), refused);
});
