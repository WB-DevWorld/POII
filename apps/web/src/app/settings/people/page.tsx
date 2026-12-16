import type { Metadata } from 'next';
import { AI_ALLOWANCE_DEFAULT_DAILY_CAP_USD, AI_CAP_MAX_USD, type AiAllowanceView, type PeopleResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { allowanceFormValues, allowanceLine, formatLimit } from '@/lib/ai-allowance';
import { apiTry } from '@/lib/api';
import { formatDay, formatTime } from '@/lib/format';
import { aiAllowanceStateTerms, codeTitle, labelOf, memberRoleTerms } from '@/lib/labels';
import { orderMembers } from '@/lib/people';
import { removeMemberAction, withdrawInvitationAction } from './actions';
import { AiAllowanceFold } from './AiAllowanceFold';
import { InviteForm } from './InviteForm';

// People (ADR-0016 slice 1), for the owner: invite someone by a one-time link as an approver or a viewer, see who is
// in, withdraw a link nobody used yet, and remove a person. Removal never deletes what they did. Roles are fixed when
// a person joins: to change one, remove them and invite them again.
// ADR-0022: each approver's AI allowance in one line under their role, and a fold "AI allowance…" where the owner allows
// AI (a daily limit per provider, Most capable or not, with the password) or takes it away (no password). Off by default.

export const metadata: Metadata = { title: 'People' };
export const dynamic = 'force-dynamic';

export default async function PeoplePage() {
  const people = await apiTry<PeopleResponse>('/v1/people');
  if (!people.ok && people.problem.code === 'role_not_allowed') {
    return (
      <section>
        <h1>People</h1>
        <p className="notice" role="status" data-testid="people-not-allowed">
          Only the owner invites and removes people. Ask them if someone should join or leave.
        </p>
      </section>
    );
  }
  const members = people.ok ? orderMembers(people.data.members) : [];
  const nameOf = new Map(members.map(m => [m.actorId, m.displayName]));
  return (
    <section>
      <h1>People</h1>
      <p className="lede" data-testid="page-purpose">
        Invite someone to read what is in POII, or to confirm decisions with you. Each person signs in with their own login
        and password. Removing someone never deletes what they did.
      </p>
      <InviteForm openIds={people.ok ? people.data.invitations.map(i => i.id) : null} />
      {!people.ok ? (
        <ProblemNotice problem={people.problem} title="The people could not be loaded." />
      ) : (
        <>
          <div className="card" data-testid="invitations">
            <h2>Links not used yet</h2>
            {people.data.invitations.length === 0 ? (
              <p className="hint">None. A link disappears from here when someone joins with it, when it expires or when you withdraw it.</p>
            ) : (
              <table data-testid="invitation-list">
                <thead>
                  <tr><th>For</th><th>Made</th><th>Works until</th><th><span className="visually-hidden">Actions</span></th></tr>
                </thead>
                <tbody>
                  {people.data.invitations.map(invitation => (
                    <tr key={invitation.id} data-invitation-id={invitation.id}>
                      <td data-code={invitation.role} title={codeTitle(memberRoleTerms, invitation.role)}>
                        {labelOf(memberRoleTerms, invitation.role)}
                      </td>
                      <td className="nowrap">{formatTime(invitation.createdAt)}</td>
                      <td className="nowrap">{formatTime(invitation.expiresAt)}</td>
                      <td>
                        {/* A quiet fold first, like "Remove…": the red button is for the confirming step only. */}
                        <details data-testid="invitation-withdraw">
                          <summary className="fold">Withdraw…</summary>
                          <p className="hint">The link stops working at once. Nobody can join with it any more.</p>
                          <ActionForm action={withdrawInvitationAction} aria-label={`Withdraw the ${labelOf(memberRoleTerms, invitation.role).toLowerCase()} link made ${formatTime(invitation.createdAt)}`}>
                            <input type="hidden" name="invitationId" value={invitation.id} />
                            <SubmitButton className="danger">Withdraw</SubmitButton>
                          </ActionForm>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card" data-testid="members">
            <h2 id="members-title">Who is in</h2>
            {/* Its own scroll box on a phone, and often with no button in it (only the owner): focusable, so the
                keyboard can scroll it too (axe: scrollable-region-focusable). */}
            <div className="table-wrap" role="region" aria-labelledby="members-title" tabIndex={0}>
              <table data-testid="member-list">
                <thead>
                  <tr><th>Name</th><th>Role</th><th>Joined</th><th>Invited by</th><th><span className="visually-hidden">Actions</span></th></tr>
                </thead>
                <tbody>
                  {members.map(m => (
                    <tr key={m.actorId} data-actor-id={m.actorId} data-removed={m.removedAt ? '' : undefined}>
                      <td>
                        {m.displayName}
                        {m.removedAt ? (
                          <div>
                            <span className="tag danger" data-code="removed">Removed {formatDay(m.removedAt)}</span>
                          </div>
                        ) : null}
                      </td>
                      <td data-code={m.role} title={codeTitle(memberRoleTerms, m.role)}>
                        {labelOf(memberRoleTerms, m.role)}
                        {m.aiAllowance ? (
                          <div className="hint" data-testid="member-ai" data-code={m.aiAllowance.state} title={codeTitle(aiAllowanceStateTerms, m.aiAllowance.state)}>
                            {allowanceLine(m.aiAllowance)}
                          </div>
                        ) : null}
                      </td>
                      <td className="nowrap">{formatDay(m.joinedAt)}</td>
                      <td>{m.invitedByActorId ? (nameOf.get(m.invitedByActorId) ?? 'Someone') : '—'}</td>
                      <td>
                        {m.aiAllowance ? <AiAllowanceFoldFor actorId={m.actorId} name={m.displayName} allowance={m.aiAllowance} /> : null}
                        {m.role !== 'owner' && !m.removedAt ? (
                          <details data-testid="member-remove">
                            <summary className="fold">Remove…</summary>
                            <p className="hint">
                              {m.displayName} is signed out at once and can no longer sign in. Everything they did stays, with their name.
                              To let them back in, invite them again: they will choose a new login.
                            </p>
                            <ActionForm action={removeMemberAction} aria-label={`Remove ${m.displayName}`}>
                              <input type="hidden" name="actorId" value={m.actorId} />
                              <SubmitButton className="danger">Remove {m.displayName}</SubmitButton>
                            </ActionForm>
                          </details>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hint">
              A role is fixed when the person joins. To change it, remove them and invite them again. An approver’s
              confirmations are recorded as delegated and name them. An approver uses AI only when you allow it, within their
              own daily limit; what AI drafts waits for review until someone confirms it.
            </p>
          </div>
        </>
      )}
    </section>
  );
}

/** ADR-0022: one approver's AI allowance: the form (turn on or change, with the password) and, while on, "Take AI away". */
function AiAllowanceFoldFor({ actorId, name, allowance }: { actorId: string; name: string; allowance: AiAllowanceView }) {
  const values = allowanceFormValues(allowance, AI_ALLOWANCE_DEFAULT_DAILY_CAP_USD);
  return (
    <AiAllowanceFold
      actorId={actorId}
      name={name}
      on={allowance.state === 'on'}
      dailyCapUsd={values.dailyCapUsd}
      topTierAllowed={values.topTierAllowed}
      maxDaily={formatLimit(AI_CAP_MAX_USD.daily)}
    />
  );
}
