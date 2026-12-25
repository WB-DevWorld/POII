import type { Metadata } from 'next';
import s from '../reset-password.module.css';

// After a password was set with a reset link (ADR-0009 Amendment 1). An address of its own, without the link's secret.
export const metadata: Metadata = { title: 'Password set', robots: { index: false, follow: false } };

export default function PasswordSetPage() {
  return (
    <section className={s.column}>
      <h1>Password set</h1>
      <p className="lede" role="status" data-testid="reset-done">
        Your new password is set, and you are signed out everywhere. Sign in with your login and the new password.
      </p>
      <p>
        Access tokens and assistants you connected still work. If someone else may have used your account, sign in and
        end them under <a className="link" href="/tokens">Tokens</a> and <a className="link" href="/settings/connector">Assistants</a>.
      </p>
      <p>
        <a className="button" href="/signin">Sign in</a>
      </p>
    </section>
  );
}
