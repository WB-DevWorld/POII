import type { Metadata } from 'next';
import Link from 'next/link';
import type { WorkApp, WorkAppSettings, WorkAppsResponse, WorkAppView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { JobWatcher } from '@/components/JobWatcher';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry } from '@/lib/api';
import { listState } from '@/lib/connector-clients';
import { formatDay, formatTime } from '@/lib/format';
import { codeTitle, labelOf, workAppStateTerms, workAppTerms } from '@/lib/labels';
import { fieldValue, isWorkApp, placesText, scheduleOf, SCHEDULES, totalsText, WORK_APP_GUIDES, WORK_APPS } from '@/lib/work-apps';
import { aiAction, connectAction, disconnectAction, keyAction, readNowAction, scheduleAction } from './actions';

// Work apps (ADR-0027): the owner connects GitHub, Slack, Jira, Google Drive or a mailbox, and POII reads them into
// sources. One call loads the page: the list holds everything it shows. The API answers 404 while the feature is off,
// and the page then says so; someone without `manage_work_apps` gets a plain sentence. Which app to connect is in the
// address (`?app=`), so choosing one works without JavaScript.

export const metadata: Metadata = { title: 'Work apps' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/connector-apps';
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function WorkAppsPage({ searchParams }: { searchParams: SearchParams }) {
  const [sp, apps] = await Promise.all([searchParams, apiTry<WorkAppsResponse>('/v1/connector-apps')]);
  const state = apps.ok ? null : listState(apps.problem);

  if (state === 'off' || state === 'not_allowed') {
    return (
      <section>
        <h1>Work apps</h1>
        <p className="notice" role="status" data-testid={`work-apps-${state === 'off' ? 'off' : 'not-allowed'}`}>
          {state === 'off'
            ? 'Work apps are switched off on this POII. Once the owner switches them on, POII can read GitHub, Slack, Jira, Google Drive and a mailbox into sources.'
            : 'Only the owner connects work apps. Ask the owner if POII should read one. What they bring in is in Sources, like everything else.'}
        </p>
        {state === 'off' ? (
          <>
            <p className="hint">The owner switches them on in the server settings.</p>
            <TechnicalDetails rows={[['checklist', 'docs/runbooks/work-apps.md']]} />
          </>
        ) : null}
      </section>
    );
  }

  const items = apps.ok ? apps.data.items : [];
  const chosen = isWorkApp(sp.app) ? sp.app : null;
  return (
    <section>
      <h1>Work apps</h1>
      <p className="lede" data-testid="page-purpose">
        POII reads the places you name in these apps and keeps what it finds as sources. It never writes to them, and it never makes or
        confirms a record from them: you do that, as with any source.
      </p>

      <div className="card" data-testid="work-app-connect">
        <h2 id="connect">Connect an app</h2>
        {apps.ok && items.length >= apps.data.max ? (
          <p className="hint">You have {apps.data.max} connections, the most there can be. Disconnect one to add another.</p>
        ) : (
          <>
            <nav className="row" aria-label="App to connect">
              {WORK_APPS.map(app => (
                <Link key={app} className="button secondary" href={`${PATH}?app=${app}#connect`} aria-current={chosen === app ? 'true' : undefined} prefetch={false}>
                  {labelOf(workAppTerms, app)}
                </Link>
              ))}
            </nav>
            {chosen ? <ConnectForm key={chosen} app={chosen} /> : null}
          </>
        )}
      </div>

      <h2>Connected</h2>
      {!apps.ok ? (
        <ProblemNotice problem={apps.problem} title="The connections could not be loaded." />
      ) : items.length === 0 ? (
        <p className="hint" data-testid="work-apps-none">None yet. Choose an app above.</p>
      ) : (
        items.map(item => <Connection key={item.id} item={item} isNew={sp.connected === item.id} />)
      )}
    </section>
  );
}

function Fields({ app, prefix, settings }: { app: WorkApp; prefix: string; settings?: WorkAppSettings }) {
  const guide = WORK_APP_GUIDES[app];
  const keyId = `${prefix}-secret`;
  return (
    <>
      {guide.fields.map(field => {
        const id = `${prefix}-${field.name}`;
        const props = {
          id, name: field.name, required: true, placeholder: field.placeholder, autoComplete: 'off', spellCheck: false,
          'aria-describedby': `${id}-hint`, defaultValue: settings ? fieldValue(settings, field.name) : '',
        };
        return (
          <div key={field.name}>
            <label htmlFor={id}>{field.label}</label>
            {field.list ? <textarea {...props} className="short" /> : <input {...props} type={field.type ?? 'text'} />}
            <p className="hint" id={`${id}-hint`}>{field.hint}</p>
          </div>
        );
      })}
      <label htmlFor={keyId}>{guide.key}</label>
      {guide.keyIsFile ? (
        <textarea id={keyId} name="secret" className="short" required autoComplete="off" spellCheck={false} aria-describedby={`${keyId}-hint`} />
      ) : (
        <input id={keyId} name="secret" type="password" required autoComplete="new-password" aria-describedby={`${keyId}-hint`} />
      )}
      <p className="hint" id={`${keyId}-hint`}>POII keeps it encrypted, never shows it again and leaves it out of backups.</p>
    </>
  );
}

function Schedule({ id, value }: { id: string; value: string }) {
  return (
    <>
      <label htmlFor={id}>When POII reads it</label>
      <select id={id} name="every" defaultValue={value} key={value}>
        {SCHEDULES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>
    </>
  );
}

function ConnectForm({ app }: { app: WorkApp }) {
  const guide = WORK_APP_GUIDES[app];
  const name = labelOf(workAppTerms, app);
  return (
    <>
      <h3>{name}</h3>
      <p>{guide.reads}</p>
      <ol className="compact" data-testid="work-app-steps">{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
      <ActionForm action={connectAction} aria-label={`Connect ${name}`} testId="work-app-form">
        <input type="hidden" name="app" value={app} />
        <label htmlFor="connect-name">Name</label>
        <input id="connect-name" name="name" required maxLength={100} autoComplete="off" defaultValue={name} />
        <Fields app={app} prefix="connect" />
        <fieldset>
          <legend>May what it brings in be sent to AI?</legend>
          <label className="check"><input type="radio" name="ai" value="never" required /> <span>Never send to AI</span></label>
          <label className="check"><input type="radio" name="ai" value="allowed" required /> <span>It may be sent to AI when AI is switched on</span></label>
        </fieldset>
        <Schedule id="connect-every" value="off" />
        <p className="hint">The first reading goes back 30 days.</p>
        <div className="row actions"><SubmitButton>Check and connect</SubmitButton></div>
      </ActionForm>
    </>
  );
}

function Connection({ item, isNew }: { item: WorkAppView; isNew: boolean }) {
  const app = labelOf(workAppTerms, item.settings.app);
  const id = <input type="hidden" name="id" value={item.id} />;
  return (
    <div className="card" id={`connection-${item.id}`} data-testid="work-app" data-state={item.state}>
      <h3>{item.name}</h3>
      {isNew && !item.lastReadAt ? <p className="notice ok" role="status">{app} is connected. Nothing is read until you press “Read now” or its time comes.</p> : null}
      <p>
        {app}: {placesText(item.settings)}{' '}
        <span className={`tag ${item.state === 'needs_attention' ? 'danger' : ''}`} data-code={item.state} title={codeTitle(workAppStateTerms, item.state)}>
          {labelOf(workAppStateTerms, item.state)}
        </span>{' '}
        <span className="tag">{item.aiAllowed ? 'May be sent to AI' : 'Never sent to AI'}</span>
      </p>
      <p className="hint" data-testid="work-app-totals">
        {totalsText(item.totals)}. {item.lastReadAt ? `Last read ${formatTime(item.lastReadAt)}.` : 'Not read to the end yet.'}{' '}
        {item.nextReadAt ? `Next ${formatTime(item.nextReadAt)}.` : null} Goes back to {formatDay(item.readFrom)}.
      </p>
      {item.problem ? (
        <div className="notice danger" role="status" data-testid="work-app-problem" data-code={item.problem.code}>
          <strong>The last reading stopped.</strong> {item.problem.message}
          {item.state === 'needs_attention' ? ' POII does not read it by itself until you change the key or places below.' : ''}
        </div>
      ) : null}
      {item.jobId ? (
        <JobWatcher key={item.jobId} jobId={item.jobId} label={`Reading ${item.name}`} checkHref={PATH} />
      ) : (
        <ActionForm action={readNowAction} aria-label={`Read ${item.name}`}>
          {id}
          <SubmitButton>Read now</SubmitButton>
        </ActionForm>
      )}
      <details data-testid="work-app-change">
        <summary className="fold">Change…</summary>
        <ActionForm action={scheduleAction} aria-label={`When POII reads ${item.name}`}>
          {id}
          <Schedule id={`every-${item.id}`} value={scheduleOf(item)} />
          <div className="row actions"><SubmitButton className="secondary">Save when it reads</SubmitButton></div>
        </ActionForm>
        <ActionForm action={aiAction} aria-label={`AI and ${item.name}`}>
          {id}
          <input type="hidden" name="aiAllowed" value={item.aiAllowed ? 'false' : 'true'} />
          <p className="hint">
            {item.aiAllowed
              ? 'After this, what it brings in or changes is never sent to AI. Sources that do not change keep their own setting.'
              : 'After this, new sources from it may be sent to AI. Sources already here stay never sent until you change each one.'}
          </p>
          <SubmitButton className="secondary">{item.aiAllowed ? 'Never send to AI' : 'Allow sending to AI'}</SubmitButton>
        </ActionForm>
        <ActionForm action={keyAction} aria-label={`Key and places of ${item.name}`}>
          {id}
          <input type="hidden" name="app" value={item.settings.app} />
          <p className="hint">Changing where it reads needs the key again.</p>
          <Fields app={item.settings.app} prefix={`change-${item.id}`} settings={item.settings} />
          <div className="row actions"><SubmitButton className="secondary">Check and save</SubmitButton></div>
        </ActionForm>
      </details>
      <details data-testid="work-app-disconnect">
        <summary className="fold">Disconnect…</summary>
        <p className="hint">POII forgets the key and stops reading. The sources it brought in stay. Also revoke the key in {app} itself.</p>
        <ActionForm action={disconnectAction} aria-label={`Disconnect ${item.name}`}>
          {id}
          <SubmitButton className="danger">Disconnect {item.name}</SubmitButton>
        </ActionForm>
      </details>
      <TechnicalDetails rows={[['Account', item.account], ['Connection', item.id]]} />
    </div>
  );
}
