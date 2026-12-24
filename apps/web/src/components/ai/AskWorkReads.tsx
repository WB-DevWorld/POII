// ADR-0024 §11 and §13: the list of a question's reads, in the order asked: what the model asked for (by its key and the
// title POII may show), how much of it was sent or why not, its size and the start of its sha256, and the step whose
// request carried it. A list, not a table, so it reads on a phone; long titles wrap. Never the text of a read, and never
// a title that would reveal something marked never send to AI (the API leaves it out). On the round check of "Ask every
// time" (`ifSent`) nothing has been sent yet: each read says what "Send these" would send. A file read or attached whole
// or in part also says where in the file the characters sent lie (ADR-0025 §3): "pages 1 to 3", "sheet Prices, A1:D9".
// Steps count from the first round of the question's newest sending (`firstRoundNo`), as the steps above the list do.
import type { ChatReadView } from '@poii/contracts';
import s from '@/app/ask/ask.module.css';
import { readOutcomeWords, readTargetWords, stepNo } from '@/lib/ai-work';
import { placeWords } from '@/lib/file-parts';
import { chatReadKindTerms, chatReadOutcomeTerms, chatReadRefusalTerms, codeTitle, labelOf } from '@/lib/labels';

type Props = { reads: readonly ChatReadView[]; testId?: string; ifSent?: boolean; firstRoundNo?: number };

export function AskWorkReads({ reads, testId = 'ask-work-reads', ifSent = false, firstRoundNo = 1 }: Props) {
  if (!reads.length) return <p className="hint" data-testid={`${testId}-none`}>The model asked to read nothing.</p>;
  return (
    <ol className={s.reads} data-testid={testId}>
      {reads.map(read => (
        <li key={`${read.roundNo}-${read.orderNo}`} data-testid="ask-work-read" data-kind={read.kind ?? undefined} data-outcome={read.outcome ?? 'waiting'}>
          {read.kind ? (
            <>
              <span className={s.readKind} data-code={read.kind} title={codeTitle(chatReadKindTerms, read.kind)}>
                {labelOf(chatReadKindTerms, read.kind)}
              </span>{' '}
            </>
          ) : null}
          {readTargetWords(read)}
          <br />
          <span
            data-code={read.reason ?? read.outcome ?? undefined}
            title={read.reason ? codeTitle(chatReadRefusalTerms, read.reason) : read.outcome ? codeTitle(chatReadOutcomeTerms, read.outcome) : undefined}
          >
            {ifSent && read.outcome !== null ? `With Send these: ${readOutcomeWords(read)}` : readOutcomeWords(read)}
          </span>
          {read.places?.length ? <> · <span data-testid="ask-work-read-places">{read.places.map(placeWords).join('; ')}</span></> : null}
          {read.readKey ? <> · <span className="mono">{read.readKey}</span></> : null}
          {read.textSha256Prefix ? <> · <span className="mono">sha256 {read.textSha256Prefix}…</span></> : null}
          {ifSent ? '' : read.roundNo === 0 ? ' · sent with your message' : read.sentInRound ? ` · sent in step ${stepNo(read.sentInRound, firstRoundNo)}` : read.outcome !== 'refused' ? ' · not sent yet' : ''}
        </li>
      ))}
    </ol>
  );
}
