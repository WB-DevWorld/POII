import type { Metadata } from 'next';
import { AI_ALLOWANCE_DEFAULT_DAILY_CAP_USD, AI_CAP_MAX_USD, type AiAllowanceView, type PeopleResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Icon } from '@/components/Icon';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import { SettingsCrumb } from '@/components/SettingsCrumb';
import { allowanceFormValues, allowanceLine, formatLimit } from '@/lib/ai-allowance';
import { apiTry } from '@/lib/api';
import { formatDay, formatTime } from '@/lib/format';
import { aiAllowanceStateTerms, codeTitle, labelOf, memberRoleTerms } from '@/lib/labels';
import { initials, orderMembers } from '@/lib/people';
import f from '../family.module.css';
import { changeRoleAction, removeMemberAction, withdrawInvitationAction } from './actions';
import { AiAllowanceFold } from './AiAllowanceFold';
import { InviteForm } from './InviteForm';
import { PasswordResetFold } from './PasswordResetFold';

// People (ADR-0016 slice 1), for the owner: invite someone by a one-time link as an approver or a viewer, see who is
// in, withdraw a link nobody used yet, and remove a person. Removal never deletes what they did. An approver
// becomes a viewer, or the other way round, in place (the fold "Change role…"), where the API says the role can change.
// ADR-0022: each approver's AI allowance in one line under their role, and a fold "AI allowance…" where the owner allows
// AI (a daily limit per provider, Most capable or not, with the password) or takes it away (no password). Off by default.
// ADR-0009 Amendment 1: a fold "Reset password…" makes a one-time link for a member who forgot theirs, where the API says it can.

export const metadata: Metadata = { title: 'People' };
export const dynamic = 'force-dynamic';

export default async function PeoplePage() {
  const people = await apiTry<PeopleResponse>('/v1/people');
  if (!people.ok && people.problem.code === 'role_not_allowed') {
    return (
      <section>
        <SettingsCrumb />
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
      <SettingsCrumb />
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
              // Rows, not a table (owner decision 16): what the link is for, when it was made and until when it works;
              // "Withdraw…" folds under it at full width.
              <ul className={r.rows} data-testid="invitation-list">
                {people.data.invitations.map(invitation => (
                  <li key={invitation.id} className={r.row} data-invitation-id={invitation.id}>
                    <div className={r.head}>
                      <span className={r.tile}><Icon name="people" /></span>
                      <div className={r.text}>
                        <p className={r.title}>
                          Link to join as{' '}
                          <span data-code={invitation.role} data-testid="invitation-role" title={codeTitle(memberRoleTerms, invitation.role)}>
                            {labelOf(memberRoleTerms, invitation.role)}
                          </span>
                        </p>
                        <p className={r.meta}>
                          made {formatTime(invitation.createdAt)} · works until {formatTime(invitation.expiresAt)}
                        </p>
                      </div>
                    </div>
                    <div className={`${f.folds} ${f.pastTile}`}>
                      {/* A quiet fold first, like "Remove…": the red button is for the confirming step only. */}
                      <details data-testid="invitation-withdraw">
                        <summary className="fold">Withdraw…</summary>
                        <p className="hint">The link stops working at once. Nobody can join with it any more.</p>
                        <ActionForm action={withdrawInvitationAction} aria-label={`Withdraw the ${labelOf(memberRoleTerms, invitation.role).toLowerCase()} link made ${formatTime(invitation.createdAt)}`}>
                          <input type="hidden" name="invitationId" value={invitation.id} />
                          <SubmitButton className="danger">Withdraw</SubmitButton>
                        </ActionForm>
                      </details>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card" data-testid="members">
            <h2 id="members-title">Who is in</h2>
            {/* Rows, not a table (owner decision 16): a person's round mark, their name, their role, when they joined and
                who invited them, and their AI allowance; the folds "AI allowance…" and "Remove…" open under the row at full
                width, never squeezed into a cell on a phone. */}
            <ul className={r.rows} aria-labelledby="members-title" data-testid="member-list">
              {members.map(m => (
                <li key={m.actorId} className={r.row} data-actor-id={m.actorId} data-removed={m.removedAt ? '' : undefined}>
                  <div className={`${r.head} ${f.top}`}>
                    <span className={r.avatar} data-initials={initials(m.displayName)} aria-hidden="true" />
                    <div className={r.text}>
                      <p className={r.title} data-testid="member-name">{m.displayName}</p>
                      <p className={r.meta}>
                        <span data-code={m.role} data-testid="member-role" title={codeTitle(memberRoleTerms, m.role)}>
                          {labelOf(memberRoleTerms, m.role)}
                        </span>
                        {' · '}joined {formatDay(m.joinedAt)}
                        {m.invitedByActorId ? <> · invited by {nameOf.get(m.invitedByActorId) ?? 'someone'}</> : null}
                      </p>
                      {m.aiAllowance ? (
                        <p className={r.meta} data-testid="member-ai" data-code={m.aiAllowance.state} title={codeTitle(aiAllowanceStateTerms, m.aiAllowance.state)}>
                          {allowanceLine(m.aiAllowance)}
                        </p>
                      ) : null}
                    </div>
                    {m.removedAt ? (
                      <p className={`${r.tags} ${f.tags}`}>
                        <span className="tag danger" data-code="removed">Removed {formatDay(m.removedAt)}</span>
                      </p>
                    ) : null}
                  </div>
                  {m.aiAllowance || m.canChangeRole || m.canResetPassword || (m.role !== 'owner' && !m.removedAt) ? (
                    <div className={`${f.folds} ${f.pastFace}`}>
                      {m.aiAllowance ? <AiAllowanceFoldFor actorId={m.actorId} name={m.displayName} allowance={m.aiAllowance} /> : null}
                      {m.canChangeRole ? <ChangeRoleFold actorId={m.actorId} name={m.displayName} role={m.role} /> : null}
                      {m.canResetPassword ? <PasswordResetFold actorId={m.actorId} name={m.displayName} /> : null}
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
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="hint">
              An approver’s
              confirmations are recorded as delegated and name them. An approver uses AI only when you allow it, within their
              own daily limit; what AI drafts waits for review until someone confirms it.
            </p>
          </div>
        </>
      )}
    </section>
  );
}

/** The other role a member can have, and what changes with it. */
function ChangeRoleFold({ actorId, name, role }: { actorId: string; name: string; role: string }) {
  const next = role === 'approver' ? 'viewer' : 'approver';
  const label = labelOf(memberRoleTerms, next).toLowerCase();
  return (
    <details data-testid="member-change-role">
      <summary className="fold">Change role…</summary>
      <p className="hint">
        {next === 'viewer'
          ? `${name} stays signed in and can only read from now on. Any AI allowance ends. What they confirmed stays, with their name.`
          : `${name} stays signed in, and can add sources and records and confirm or reject them from now on. They use AI only if you allow it.`}
      </p>
      <ActionForm action={changeRoleAction} aria-label={`Change the role of ${name}`}>
        <input type="hidden" name="actorId" value={actorId} />
        <input type="hidden" name="role" value={next} />
        <SubmitButton className="secondary">Make {name} {next === 'viewer' ? 'a' : 'an'} {label}</SubmitButton>
      </ActionForm>
    </details>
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
