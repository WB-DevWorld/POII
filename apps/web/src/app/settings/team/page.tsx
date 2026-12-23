import type { Metadata } from 'next';
import type { AuditListResponse, TeamResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { actionWords } from '@/lib/audit-log';
import { formatDay, formatTime } from '@/lib/format';
import { codeTitle, labelOf, memberRoleTerms } from '@/lib/labels';
import { meTry } from '@/lib/me';
import type { SearchParams } from '@/lib/notices';
import { rolesToOffer, sessionWords, signInWords, TEAM_PAGE, teamOffset } from '@/lib/team';
import { endSessionsAction, setRoleAction } from './actions';

// Team admin (ADR-0016 Amendment 1, part B), for the owner and admins: who is in, their role and sign-ins, what is
// switched on, and the latest changes to people and access. Two calls side by side. Inviting and removing stay on the
// People page, tokens and limits on theirs. While team admin is off the API answers 404 and the page says so.

export const metadata: Metadata = { title: 'Team admin' };
export const dynamic = 'force-dynamic';

const FEATURES = [
  ['passwordSignIn', 'Sign-in with a password'], ['accessLobby', 'Sign-in with AccessLobby'], ['teamSignIn', 'Invited people use AccessLobby too'], ['auditLog', 'Reading the audit log'],
  ['connector', 'Connected assistants'], ['ai', 'AI'],
] as const;

export default async function TeamAdminPage({ searchParams }: { searchParams: SearchParams }) {
  const offset = teamOffset((await searchParams).offset);
  const [team, me, log] = await Promise.all([
    apiTry<TeamResponse>(`/v1/team?limit=${TEAM_PAGE}&offset=${offset}`),
    meTry(),
    apiTry<AuditListResponse>('/v1/audit?area=access&limit=10'),
  ]);
  if (!team.ok && (team.problem.status === 404 || team.problem.code === 'role_not_allowed')) {
    return (
      <section>
        <h1>Team admin</h1>
        <p className="notice" role="status" data-testid={team.problem.status === 404 ? 'team-off' : 'team-not-allowed'}>
          {team.problem.status === 404
            ? 'Team admin is off on this POII. The owner still invites and removes people on the People page.'
            : 'Only the owner and admins run the team. Ask one of them if something should change.'}
        </p>
      </section>
    );
  }
  if (!team.ok) {
    return (
      <section>
        <h1>Team admin</h1>
        <ProblemNotice problem={team.problem} title="The team could not be loaded." />
      </section>
    );
  }
  const { members, total, openInvitations, features } = team.data;
  const canManageAdmins = me.ok && (me.data.allowed ?? []).includes('manage_admins');
  return (
    <section>
      <h1>Team admin</h1>
      <p className="lede" data-testid="page-purpose">
        Who is in, what each person may do, and where they are signed in. {total === 1 ? '1 person is' : `${total} people are`} in
        {openInvitations ? `, and ${openInvitations === 1 ? '1 invitation is' : `${openInvitations} invitations are`} not used yet` : ''}.{' '}
        <a href="/settings/people">Invite or remove people</a>.
      </p>
      <div className="card">
        <h2 id="team-people">People</h2>
        <div className="table-wrap" role="region" aria-labelledby="team-people" tabIndex={0}>
          <table data-testid="team-list">
            <thead><tr><th>Name</th><th>Role</th><th>Signs in with</th><th>Now</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
            <tbody>
              {members.map(m => (
                <tr key={m.actorId} data-actor-id={m.actorId}>
                  <td>{m.displayName}<div className="hint">Joined {formatDay(m.joinedAt)}</div></td>
                  <td data-code={m.role} title={codeTitle(memberRoleTerms, m.role)}>{labelOf(memberRoleTerms, m.role)}</td>
                  <td>{signInWords(m)}</td>
                  <td>
                    {sessionWords(m.sessions)}
                    {m.lastSignInAt ? <div className="hint">Latest {formatTime(m.lastSignInAt)}</div> : null}
                  </td>
                  <td>
                    {m.manageable ? (
                      <details data-testid="team-change">
                        <summary className="fold">Change…<span className="visually-hidden"> {m.displayName}</span></summary>
                        <ActionForm action={setRoleAction} aria-label={`Change the role of ${m.displayName}`}>
                          <input type="hidden" name="actorId" value={m.actorId} />
                          <label htmlFor={`role-${m.actorId}`}>New role</label>
                          <select id={`role-${m.actorId}`} name="role">
                            {rolesToOffer(m.role, canManageAdmins).map(role => <option key={role} value={role}>{labelOf(memberRoleTerms, role)}</option>)}
                          </select>
                          <p className="hint">
                            {m.role === 'approver' ? 'If they may use AI, that ends with the approver role.' : m.role === 'admin' ? 'Invitations they made that nobody used stop working.' : 'What they did stays as it is.'}
                          </p>
                          <SubmitButton>Change the role</SubmitButton>
                        </ActionForm>
                        {m.sessions ? (
                          <ActionForm action={endSessionsAction} aria-label={`Sign ${m.displayName} out everywhere`}>
                            <input type="hidden" name="actorId" value={m.actorId} />
                            <p className="hint">Ends every sign-in at once. They can sign in again; to keep someone out, remove them.</p>
                            <SubmitButton className="danger">Sign out everywhere</SubmitButton>
                          </ActionForm>
                        ) : null}
                      </details>
                    ) : null}
                    {log.ok ? <a className="link" href={`/settings/audit?actorId=${m.actorId}`}>What they did<span className="visually-hidden">: {m.displayName}</span></a> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="pager">
          {offset > 0 ? <a href={`/settings/team?offset=${offset - TEAM_PAGE}`}>Previous</a> : null}
          {offset > 0 && offset + members.length < total ? ' · ' : null}
          {offset + members.length < total ? <a href={`/settings/team?offset=${offset + TEAM_PAGE}`}>Next</a> : null}
        </p>
      </div>
      <div className="card" data-testid="team-features">
        <h2>What is switched on</h2>
        <dl className="pairs">
          {FEATURES.map(([key, words]) => (
            <div key={key}><dt>{words}</dt><dd>{features[key] ? 'On' : 'Off'}</dd></div>
          ))}
        </dl>
        <p className="hint">The owner switches these on and off in the server settings.</p>
      </div>
      {log.ok ? (
        <div className="card" data-testid="team-activity">
          <h2>Latest changes to people and access</h2>
          <ul>
            {log.data.events.map(e => (
              <li key={e.id}>{actionWords(e.action)}, by {e.actorId ? (e.actorDisplayName ?? 'someone') : 'POII'} <span className="hint">{formatTime(e.at)}</span></li>
            ))}
          </ul>
          <p><a href="/settings/audit?area=access">See all of them in the audit log</a></p>
        </div>
      ) : null}
    </section>
  );
}
