// ADR-0019 §9, "AI spending": "Your AI approvals". Each approval in force with its scope, what it has spent, its own
// limit and its end, and "Withdraw" (no password); the ended ones below, each with why it ended. The owner sees
// everyone's (the API's answer: everyone's with `manage_caps`) and may withdraw any; only a person's own requests ever
// use their approval. "Give a standing approval" for the owner only (`canGrantStanding`), with the password. An
// approval is to send and to spend, never a record's approval (that reads "Confirmed by").
// ADR-0023 §6: a card leads with what the approval covers; its kind and its state come after.
import type { ReactNode } from 'react';
import type { AiConsentsResponse, AiConsentView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import {
  consentModelsWords, consentSubjectWords, consentTimeWords, consentUseWords, mayAddOrganising, organiseAgainHref, STANDING_NEEDS_SIGNIN,
} from '@/lib/ai-consent';
import { pricesAsOf, providerLabel, SIGNIN_SETTING } from '@/lib/ai-spending';
import type { Problem } from '@/lib/api';
import { formatTime } from '@/lib/format';
import {
  aiConsentEndReasonTerms, aiConsentModeTerms, aiConsentRenewalTerms, aiConsentStateTerms, codeTitle, labelOf,
} from '@/lib/labels';
import { withdrawConsentAction } from './actions';

type Props = {
  consents: { ok: true; data: AiConsentsResponse } | { ok: false; problem: Problem };
  actorId: string | null;
  mayManage: boolean;
  aiEnabled: boolean;
  /** Shown only with `canGrantStanding`: the owner's form (StandingForm). */
  standingForm: ReactNode;
  withdrawn: boolean;
};

export function Approvals({ consents, actorId, mayManage, aiEnabled, standingForm, withdrawn }: Props) {
  const list = consents.ok ? consents.data.consents : [];
  const inForce = list.filter(c => c.state === 'in_force');
  const ended = list.filter(c => c.state !== 'in_force');
  return (
    <section id="approvals" data-testid="ai-approvals" aria-labelledby="approvals-heading">
      <h2 id="approvals-heading">Your AI approvals</h2>
      <p>
        An approval lets POII send to an AI provider and spend within a stated scope without asking you each time: &ldquo;Ask once&rdquo;
        for one source, given on its &ldquo;Draft records with AI&rdquo; or &ldquo;Organise with AI&rdquo; page, one organising run,
        or a standing approval for the whole workspace. It covers only the tasks it names. It is to send and to spend, never to
        confirm: every draft and every suggestion still waits for a person. Withdrawing one needs no password and takes effect from
        the next request.
      </p>
      {mayManage ? (
        <p className="hint" data-testid="ai-approvals-everyone">
          As the owner you see everyone&apos;s approvals and may withdraw any of them. Only a person&apos;s own requests use their approval.
        </p>
      ) : null}
      {withdrawn ? (
        <p className="notice ok" role="status" data-testid="ai-approval-withdrawn">
          The approval is withdrawn. POII asks again from the next request; a request already on its way finishes and is counted.
        </p>
      ) : null}
      {!consents.ok ? <ProblemNotice problem={consents.problem} title="The approvals could not be loaded." /> : null}

      <h3>In force</h3>
      {inForce.length ? (
        <ul className="plain" data-testid="ai-approvals-in-force">
          {inForce.map(c => (
            <ApprovalCard key={c.id} consent={c} actorId={actorId} />
          ))}
        </ul>
      ) : consents.ok ? (
        <p className="hint" data-testid="ai-approvals-none">
          No approval is in force, so POII asks every time: it shows exactly what it would send and sends nothing until you press Send.
        </p>
      ) : null}

      {consents.ok && consents.data.canGrantStanding ? (
        standingForm
      ) : mayManage ? (
        // In words (ADR-0014); the server setting by name only under "Technical details". `break`: it is a long word that
        // must wrap on a 320 px phone.
        <div className="notice break" role="status" data-testid="standing-not-here" id="standing">
          {aiEnabled ? (
            <>
              {STANDING_NEEDS_SIGNIN}
              <details data-testid="standing-settings">
                <summary className="fold">Technical details</summary>
                <dl className="pairs mono">
                  <dt>sign-in</dt>
                  <dd>{SIGNIN_SETTING}</dd>
                </dl>
              </details>
            </>
          ) : (
            'AI is off on this POII, so no approval can be given. A standing approval can be given here once AI is on.'
          )}
        </div>
      ) : null}

      {ended.length ? (
        <>
          <h3>Ended</h3>
          <ul className="plain" data-testid="ai-approvals-ended">
            {ended.map(c => (
              <ApprovalCard key={c.id} consent={c} actorId={actorId} />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/** Why an approval is no longer in force: its end reason, or that it expired. */
function endWords(consent: AiConsentView): { code: string; label: string; title: string | undefined } {
  if (consent.state === 'ended' && consent.endReason) {
    return { code: consent.endReason, label: labelOf(aiConsentEndReasonTerms, consent.endReason), title: codeTitle(aiConsentEndReasonTerms, consent.endReason) };
  }
  return { code: consent.state, label: labelOf(aiConsentStateTerms, consent.state), title: codeTitle(aiConsentStateTerms, consent.state) };
}

export function ApprovalCard({ consent, actorId, detail = false }: { consent: AiConsentView; actorId: string | null; detail?: boolean }) {
  const subject = consentSubjectWords(consent.subject);
  const sourceHref = consent.subject.kind === 'source' && consent.subject.id && consent.subject.title ? `/sources/${encodeURIComponent(consent.subject.id)}` : null;
  const end = consent.state === 'in_force' ? null : endWords(consent);
  const Wrapper = detail ? 'div' : 'li';
  return (
    <Wrapper className="card" data-testid="ai-approval" data-consent={consent.id} data-state={consent.state} data-mode={consent.mode}>
      <p>
        <strong>{sourceHref ? <a href={`${sourceHref}/ai`}>{subject}</a> : subject}</strong> ·{' '}
        <span data-code={consent.mode} title={codeTitle(aiConsentModeTerms, consent.mode)}>{labelOf(aiConsentModeTerms, consent.mode)}</span> ·{' '}
        {providerLabel(consent.provider)}
        {consent.grantedByActorId !== actorId ? (
          <span data-testid="ai-approval-given-by"> · given by {consent.grantedByDisplayName ?? 'another person'}</span>
        ) : null}
        {end ? (
          <>
            {' '}
            · <span className="tag" data-code={end.code} title={end.title} data-testid="ai-approval-end">{end.label}</span>
          </>
        ) : (
          <>
            {' '}
            · <span className="tag ok" data-code="in_force" title={codeTitle(aiConsentStateTerms, 'in_force')}>{labelOf(aiConsentStateTerms, 'in_force')}</span>
          </>
        )}
      </p>
      <dl className="pairs">
        <dt>Covers</dt>
        <dd>{consentModelsWords(consent.tasks)}</dd>
        <dt>Spent</dt>
        <dd data-testid="ai-approval-spent">{consentUseWords(consent)}</dd>
        <dt>Prices</dt>
        <dd>{pricesAsOf(consent.priceVersion)}</dd>
        <dt>Given</dt>
        <dd>{formatTime(consent.createdAt)}</dd>
        <dt>{consent.state === 'in_force' ? 'Ends' : 'No longer in force'}</dt>
        <dd>{consentTimeWords(consent)}</dd>
      </dl>
      {consent.needsRenewal && consent.state === 'in_force' ? (
        <p className="hint" data-testid="ai-approval-renewal" data-code={consent.needsRenewal}>
          <strong>{labelOf(aiConsentRenewalTerms, consent.needsRenewal)}:</strong> POII will ask again. {aiConsentRenewalTerms[consent.needsRenewal].meaning}
        </p>
      ) : null}
      <div className="row">
        {detail ? null : (
          <a href={`/settings/ai/approvals/${encodeURIComponent(consent.id)}`} data-testid="ai-approval-uses">
            What it was used for
          </a>
        )}
        {/* ADR-0021 §8: a person's own approval in force that does not name organising is given again with it added. */}
        {!detail && mayAddOrganising(consent, actorId) ? (
          <a href={organiseAgainHref(consent.id)} data-testid="ai-approval-organise-again">
            Approve again with organising added
          </a>
        ) : null}
        {consent.state === 'in_force' ? (
          <ActionForm action={withdrawConsentAction} className="bare inline" aria-label="Withdraw this approval" testId="ai-approval-withdraw">
            <input type="hidden" name="consentId" value={consent.id} />
            <input type="hidden" name="back" value={detail ? `/settings/ai/approvals/${consent.id}` : '/settings/ai'} />
            <SubmitButton className="secondary compact">Withdraw</SubmitButton>
          </ActionForm>
        ) : null}
      </div>
    </Wrapper>
  );
}
