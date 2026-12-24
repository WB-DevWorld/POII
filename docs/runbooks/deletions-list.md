# The list of deletions, kept outside the database

Status: built 2026-12-24 on a branch, off by default, not merged and never run on a server. Number 20 of the additions for after the launch.

## Why

A restore gives back exactly what the backup held. What was deleted after that backup comes back, and a source marked "Never send to AI" after it may be sent again. The [restore runbook](rollback-and-restore.md) finds these changes in the old database or in a newer backup. When neither can be read, nothing in POII knows what they were. This list closes that gap.

## Design

| Question | Answer |
| --- | --- |
| What is in it | One line per change: what happened, the id it happened to, when, and the id of the audit event. **No text, title, name, reason or person** |
| Which changes | A source or a record deleted; a source or a project marked never-send; the same mark taken off |
| Where it is | Beside the backups, at `POII_BACKUP_TARGET`. Only a target off the server survives the loss of the server |
| When it is written | Within about 5 seconds of the change. The API reads the audit log, which is written in the same transaction as the change itself, and adds what is new. If the target cannot be reached, it tries again and nothing is skipped |
| What is lost | Changes of the last seconds before the database is lost, and any made while the target could not be reached |
| What the first run does | It reads the whole audit log once, so changes made before the list was switched on are in it too |
| How it ends up after a restore | A person runs one command. It shows what is still to do and changes nothing. Told the number it showed, it does those changes through the same code as the buttons, as the owner, each with its own audit event |

What stays as it was: the restore itself, the backup format, the database (no migration) and every existing way of deleting or marking.

**Choices, and why**

- **It reads the audit log instead of being called by each deletion.** A deletion never waits for the bucket and never fails because of it. A list written before the database commits could name a deletion that did not happen.
- **It only makes things stricter.** The latest mark of a source counts: when it was allowed again before the loss, the list leaves it alone. It never allows anything.
- **Nothing is ever taken out of the list.** After a restore the database no longer knows the later changes, so a list made again from it would lose them. Old backups are pruned as before; the list is not touched by that.
- **It is not encrypted** (*default, owner to confirm*). It holds random ids and times only, like `latest.json` beside it, and it must be readable when the owner's key is not at hand. Somebody who can read the bucket learns how often something was deleted, and nothing about what.
- **The number must be typed.** Somebody who can write to the bucket could add lines to it. They could also delete the backups, so this is no new power, but a person should see the number before anything is deleted.

## Switch it on

Set `POII_DELETIONS_LIST_ENABLED=true` on the `api` service, where `POII_BACKUP_TARGET` is set already. `GET /health/version` then shows `deletionsList: "on"`. `"failing"` means that it could not write: the log line `deletions_list.failed` says why. The API runs as usual in both cases.

## After a restore

After step 7 of the [restore runbook](rollback-and-restore.md), with AI and the connector still off, inside the `api` container:

```bash
node dist/deletions-cli.js
```

It prints one line per change that is still to do, then `Still to do: N`. When the owner agrees with the lines and the number:

```bash
node dist/deletions-cli.js --do N
```

It refuses when N is not the number it finds. Run the first command again: it must say `Still to do: 0`. A record that a confirmed record replaces cannot be deleted, and is printed as `needs a person`.

Good to know:

- Run on a healthy POII, the first command must also say 0. That is a way to check the list at any time.
- Marking a project never-send also marks the sources filed in it, as it always does. A source in it that had been allowed again on purpose is withheld again. The strict side was chosen.
- Deleting is final. If the owner wants to keep something that came back, do not use `--do`; delete the other lines by hand.
- Copies of deleted text in older backups and in packs given out before are not touched by any of this.
