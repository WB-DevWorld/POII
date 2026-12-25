# Someone lost their second step

A person who turned on the second step of the password sign-in (ADR-0009 Amendment 1) needs a code from their authenticator app, or a recovery code, at every password sign-in. This page is for when they have neither, and for after `POII_SESSION_SECRET` was changed.

## First

- **A recovery code** works in the same field as the app's code. Each works once.
- **The owner with AccessLobby connected** can sign in with AccessLobby; it asks for no POII code. Changing the second step still needs a password sign-in.
- **"Too many wrong codes"** ends by itself after 15 minutes.

## Make sure who is asking

The command below removes a protection from one account. Do it only when you know that the person themselves asks: speak to them, in person or on a call you started. A message alone is not enough.

## Turn it off for one person

You need access to the server. In a terminal of the running `api` container (its working directory is `apps/api`):

```
node dist/ops/sign-in-second-step-off.js --login <login>
```

From a checkout, with `DATABASE_URL` set: `pnpm --filter @poii/api second-step:off --login <login>`.

It prints one line. `turned_off`: done. `already_off`: nothing was on, so nothing changed. An error, and exit code 1: no person has that login, or the database cannot be reached.

What it does, for that person only:

- the second step is off, and its key and recovery codes are deleted;
- all their sessions end, and so does a sign-in waiting for its code;
- the audit log gets `auth.second_step_turned_off` with `by: server_command` and no person as its author.

Their password stays as it is. Tokens and connected assistants go on; if a device was stolen, revoke those in POII too.

Then the person signs in with their password and, if they want, turns the second step on again at `/account/second-step`.

## After `POII_SESSION_SECRET` was changed

The keys and recovery codes are encrypted with that secret, so after a change nobody's code can be checked, and the sign-in with a code fails. Run the command for each person who had the second step on. This lists their logins:

```
SELECT username FROM auth_user WHERE two_factor_enabled;
```
