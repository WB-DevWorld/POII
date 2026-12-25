# First-use test: the kit

This is the kit for the first-use test that ADR-0015 asks for (step 9 of its order, and the last sentence of its acceptance paragraph). The owner runs it with real people. You do not need to be a developer to follow it. Where a step needs a command on the computer, the owner can hand that one step to the builder agent.

**Version.** The kit describes the screens as they are once PR #215 (the first-use fixes) is merged:
- after saving, the conversation opens to be read;
- the question "Does it replace an earlier decision?" is in sight, with an optional reason;
- "Open an export" says which files it takes;
- there is a hint for marking.

Run the test on a version that includes PR #215. On an older version, tasks 1 and 4 look different from what is written here.

Files in this kit:

- this page: purpose, setup, the script, privacy, how to read the results, clean-up;
- [`first-use-test/sample-conversation.md`](first-use-test/sample-conversation.md): the made-up conversation the participant brings in;
- [`first-use-test/record-sheet.md`](first-use-test/record-sheet.md): the sheet to print, one per participant.

## 1. Purpose and pass mark

**Purpose.** Find out whether someone who has never seen POII can use it, with nothing but the Start screen to go on. We are testing POII, not the person. Every place where someone hesitates is a finding.

**The five tasks**, in this order:

1. Bring in a conversation.
2. Find it again by browsing folders.
3. Find a decision in it and confirm it.
4. Replace an earlier decision with a later one.
5. Find the current picture.

**Pass mark for one person (ADR-0015).** All five tasks done, **within 10 minutes in total** from the moment you say "Begin", **with no help**. The 10 minutes is a default and the owner confirms it. The ADR does not say whether it means all five tasks together or each one; this kit reads it as all five together, and the record sheet also keeps the time of each task, so either reading can be checked afterwards.

**Pass mark for the test (proposed, the owner confirms).** At least 4 of the 5 participants pass, and no single step is failed by 2 or more people. The ADR sets no figure for this.

"No help" means: you answer no question about how POII works, you point at nothing, you name no button, and you do not say whether they are on the right track. A task done after a hint is recorded as **Help**, and does not count as a pass.

## 2. Who to recruit

- **People who have never seen POII.** Not people who have heard it explained, seen a demo, or helped build it. Ask each one before you book them. Knowing the owner is fine, so long as they have not seen the screens.
- **Not only developers.** POII is for people who keep decisions in chats and documents. A mix is fine, but at least two should not work with software for a living.
- **How many: 5.** Five people usually show most of the problems that matter, and the next person mostly sees the same ones again. Five is also a number the owner can recruit and fit into one or two afternoons. If fewer come, say so when you record the result. If a fix is made after the first round, run a new round of 5 new people on the fixed version rather than adding people to the old one.
- **Devices.** At least two of the five on a phone, the rest on a laptop or computer. Use the phone they use every day if you can; otherwise one test phone. See section 3.
- **What to tell them beforehand** (neutral, the same for everyone):

  > You are invited to try out a new program called POII for about 30 minutes. It is the program that is being tested, not you. You do not need any preparation or any knowledge. There are no wrong answers. We will ask you to do a few simple things and to say aloud what you are thinking. We will not ask for any personal information, and you can stop at any moment.

  Do **not** tell them what POII is for, what the screens are called, what the tasks are, or that there is a time limit. Do not show them screenshots.

## 3. Setup

### One clean workspace for every participant

Each person needs a workspace that shows only the Start screen's empty state: no sources, no records, no projects. If the previous participant's work is still there, the test is spoiled (Start will not show "What to do first", and the new person can see someone else's conversation).

**Do not use staging for this.** Staging is one workspace, and the owner treats its data as real. There is no way to make a second, empty workspace on it. A conversation and decisions entered there stay in "The current picture" and in the history of the real workspace. Deleting a source does not delete the records that quoted it (the source page says they keep their history). The only way back is a restore from a backup (`runbooks/rollback-and-restore.md` §2), which needs the owner's go-ahead and stops the real site. So this kit uses a **separate, throwaway install**.

**A local install with its own empty database** is the safest way. It is the same idea the browser tests use (`apps/web/test/clean-install.ts`: an empty, migrated database with its own API and web server and its own storage folder). Do all of it in the folder of the normal local install, in Git Bash on Windows (the commands are written for it, as in the README).

Once per version of POII:

- If POII has never run on this computer, first do the README's `pnpm install --frozen-lockfile`.
- Build it: `pnpm build` (about 4 minutes). The test uses the built version, not `pnpm dev`. `pnpm dev` prepares each screen the first time it is opened (7 to 34 seconds per screen in the dry run), and it shows a round "N" button in a corner of every screen, over the marking bar.
- Make a settings file for the test: copy `.env.example` to `.env.firstuse` (git leaves it out, like `.env`) and change four lines in it:
  - `DATABASE_URL`: end it in `/poii_firstuse` instead of `/poii` (and use the password from `.env`, if it was changed there);
  - `POII_STORAGE_LOCAL_DIR`: the full path of a storage folder outside the repository, for example `C:/poii-firstuse-storage` (a short path would be read from inside `apps/api`);
  - `API_INTERNAL_URL=http://localhost:3101` and `WEB_BASE_URL=http://localhost:3100`.

  Leave the rest as in `.env.example`: `POII_IDENTITY_ADAPTER=local-owner` (no sign-in) and `POII_AI_ENABLED=false`. Do not use a developer's `.env` that turns on sign-in or AI: Start would ask for a password, or AI would be on, and the tasks expect neither. Ports 3100 and 3101 keep the test apart from the normal install, which uses 3000 and 3001; any two free ports will do.

For each participant:

1. Start PostgreSQL as the README says (`docker compose up -d postgres`). Run it, and every `docker compose` command on this page, in the folder of the normal install. From another copy of the repository, Docker tries to start a second PostgreSQL on the same port and stops with "port is already allocated", and `docker compose exec` answers `service "postgres" is not running`.
2. Create an empty database next to the normal one: `docker compose exec postgres psql -U poii -d postgres -c "CREATE DATABASE poii_firstuse"`. The storage folder must not exist yet, or be empty; POII makes it when it stores the first file.
3. Run the migrations against that database: `set -a; . ./.env.firstuse; set +a; pnpm --filter @poii/api migrate`. Nothing reads `.env.firstuse` by itself: `set -a; . ./.env.firstuse; set +a` loads it into the terminal.
4. Start the API and the web app against it, each in its own terminal, from the repository folder:
   - API: `set -a; . ./.env.firstuse; set +a; PORT=3101 pnpm --filter @poii/api start`. It is ready when it prints `"event":"api.started"`.
   - Web app: `set -a; . ./.env.firstuse; set +a; PORT=3100 pnpm --filter @poii/web start`. It warns that `next start` does not work with `output: standalone`; the browser tests start it the same way, and it works.
5. Open http://localhost:3100 in the browser. You should see **Start** with "What to do first" and no sources. The local install signs the person in as the single owner (README: "the default local identity adapter signs you in as the single owner"), so they can confirm decisions, which tasks 3 and 4 need. No password is handed out.

Between participants, delete the database and the storage folder (section 8) and make a new pair: steps 1 to 5 again. The build and `.env.firstuse` stay. Do not reuse a workspace.

Check before each session: Start shows "What to do first" with the button "Try a sample conversation"; there is no "Continue reading" card; "Files and folders" shows no projects (with the optional preparation below, only "Garden club" and its empty folder "Plant sale").

The owner can hand this setup to the builder agent. It was run as one sequence, twice with the reset of section 8 in between, on 2026-12-06 on Windows with Node and Docker.

### Phones

A local install listens on the owner's computer. A phone can reach it only if the computer is on the same network and the web app is told its own address (`WEB_BASE_URL`); nothing in the repository sets that up. Options, best first:

1. The owner or the builder agent makes the throwaway install reachable from the phone (a short piece of setup that is not written down in the repository yet).
2. A throwaway install on a server, set up like `runbooks/rebuild-on-new-server.md`, used for the test and then removed.
3. Last resort, and it does **not** meet the "at least one phone" rule: a laptop browser narrowed to phone width. It shows the phone layout but not what selecting text with a finger is like, which is the hard part on a phone.

### The conversation to bring in

- The made-up conversation is [`first-use-test/sample-conversation.md`](first-use-test/sample-conversation.md). It is about a village garden club; every name and place is invented. It holds two decisions: **Saturday 14 June** (message 3) and, later, **Sunday 15 June**, which says it replaces the Saturday date (message 7). It also holds one open question. That is what makes task 4 possible.
- It is written in the format POII's own conversation import produces (`docs/conversation-import.md`), so POII shows it as a chat, one message after another, with the speaker's name.
- Copy the file onto the device the participant will use, with the name **`Plant sale chat.md`**, in an easy place (Downloads on a computer; "Files" or "Downloads" on a phone). POII uses the file name as the title of an uploaded file, so this is the title you look for in task 2. Do not tell the participant the name beforehand.
- Back-up for a phone where the file cannot be reached: copy the file's whole text to the clipboard so that "Paste a chat" works. Use it only if the upload fails, and write it down.
- POII also has its own built-in samples: "Try a sample conversation" opens nearly the same plant-sale chat, titled as a sample, and "Another sample: choosing a backup time" opens the other. Neither counts as bringing in the conversation. See task 1.

### Optional: make "browsing folders" real

A fresh workspace has no projects or folders, so browsing in task 2 would show only a flat list ("Everything in POII, newest first") and the saved view "Not in a folder yet". To let the participant walk through a project and a folder, prepare this before each session:

1. In **Files and folders**, create a project "Garden club" and inside it a folder "Plant sale".
2. In **Rules**, add a rule: when the title contains the word "plant", file it in that folder.

Once brought in as `Plant sale chat.md`, the conversation is then filed there by itself. The task passes by any route inside Files and folders; the record sheet notes which. The rule was tried on 2026-12-06: it filed the uploaded conversation in "Garden club › Plant sale" as it was saved.

### Other setup

- A stopwatch (a phone's clock is fine).
- The printed [record sheet](first-use-test/record-sheet.md), one per participant, and a pen; or a private notes file that is **not** in this repository.
- If the participant agreed to a screen recording (section 6), switch it on and check it records before they sit down.
- Close every other POII tab. Keep zoom at 100%. Notifications off. Leave settings alone.
- Who is in the room: the facilitator, and one note-taker if you have one. Nobody else.

### What the facilitator must not do

- Do not explain what POII is or what any word or screen means.
- Do not point at, nod at or look at the right button. Do not say "try the menu".
- Do not answer "Is this right?" or "Should I click this?". Say: "What would you expect to happen?" or "It is up to you."
- Do not react to a wrong move, a page error or a slow page.
- Do not take over the device, even to scroll.
- Do not hand out a hint to save time.
- Do not call the tasks "easy" or "simple".
- Do not defend the product ("it does that because..."). Write it down.
- You may: repeat a task's wording word for word, say "Please keep saying what you are thinking", say "Take your time", and say "Tell me when you think you are done."

## 4. The script

Read the words in quotes exactly. Everything else is for you.

### Before the participant sits down

1. Check the clean workspace (section 3) and put the device at **Start**, signed in, with nothing else open.
2. Stopwatch at zero.
3. Have the consent paragraph (section 6) and the sheet ready.

### Opening, read out

> "Thank you for coming. We are trying out a program called POII. I am testing the program, not you. Nothing you do can be wrong. If something is confusing, that is useful to us, so please tell me.
>
> I will ask you to do five small things, one at a time. Please say aloud what you are looking at and what you are thinking as you go. I will not be able to help, because we want to see what it is like when you are on your own. If you get stuck, say so and try whatever you would try if I were not here.
>
> One thing about your information: I will write down how long things take and what you say, but not your name. [Read the consent paragraph from section 6 and ask for a yes.] You can stop at any time, for any reason, and it will not matter.
>
> The screen in front of you is where POII starts. On this device there is a conversation saved as a file, called Plant sale chat. It is a made-up chat between some members of a garden club. Nothing in it is real.
>
> Do you have any questions before we begin? I can't answer questions about how to use the program, but I am happy to explain anything else."

Then: "Okay. Begin." **Start the stopwatch.** Note the time of the first touch on each task.

If they ask how to do something: "What would you try if I weren't here?" Write it down as a help request.

### Task 1: bring in the conversation

**Read:** "Please bring the conversation called Plant sale chat into POII."

**What they should find.** Start is titled "Start" on a computer and "Where would you like to start?" on a phone. It has three cards: "Bring in a conversation or document", "What to do first" (while the workspace is empty; afterwards "Continue reading") and "What's decided now". Under "Bring in a conversation or document" are three buttons: **Paste a chat**, **Upload a file** and **Open an export**. The line above the buttons reads "Paste a chat, or upload a text or Markdown file. “Open an export” takes the data export from ChatGPT or Claude: the ZIP file, or the conversations.json inside it (a newer ChatGPT export splits that into conversations-000.json, conversations-001.json and so on). The original is kept exactly as it was." "Upload a file" and "Paste a chat" both lead to the form "Add a source" (the field "…or upload a file"; the text box "Paste text or Markdown"). **Save source** saves it.

**Success on screen.** The conversation opens to be read: the reading view, headed "Plant sale chat.md", with the notice "Saved. Select a passage to mark a decision." While nothing is marked, every message is shown, and a line above the text says "To mark a decision, select its words and choose Decision." The conversation also shows under "Continue reading" on Start and in "Sources" (under More).

**Notes.**
- "Open an export" is for the export files from ChatGPT or Claude, which this file is not. Its page says which files it takes. If they choose `Plant sale chat.md` there anyway, it says the file is not a ChatGPT or Claude export, with the link "Bring in a conversation or document" to "Add a source". If they follow the link and save the file there, the task is a Pass; count the visit as a dead end. If they cannot go on, that is a stuck moment; note it and say nothing.
- If they press **Try a sample conversation**, that brings in POII's own copy of the plant-sale chat, with one suggestion already marked (its title begins "Sample:", as the backup-time sample's does). That is not the task, although the words are nearly the same. When they say they are done, say once: "That is a sample the program makes. The one I meant is the file called Plant sale chat." Write it down as a help moment and let the clock run. Task 1 is then **Help**, not Pass.
- If they type their own title, that is fine; use theirs in the later tasks.
- If they choose the file but never press "Save source", nothing is saved. Note it.

### Task 2: find it again by browsing folders

**Read:** "Now imagine you come back tomorrow. Please go back to the beginning and find that conversation again, by looking through your files and folders. Please do not use the search."

**What they should find.** **Files and folders** in the menu (on a computer the menu is on the left: Start, Files and folders, Waiting for review, The current picture, Search; on a phone the tab reads "Files", its full name being "Files and folders"). Start also says "Prefer folders? Open Files and folders." The page "Files and folders" has a pane "Projects and folders" and a pane "Saved views" ("Decided now", "Waiting for me", "Replaced decisions", "Never sent to AI", "Not in a folder yet"). The list says "Everything in POII, newest first." and shows "Plant sale chat.md". With the optional preparation the route is "Files and folders", then "Garden club", then "Plant sale", then the conversation.

**Success on screen.** They open "Plant sale chat.md" from Files and folders (from the list, from "Not in a folder yet", or through the prepared project and folder): either its reading view or its details panel ("Open to read" button) is on screen. Write down which route they took.

**Notes.**
- If they use **Search**, or the **Continue reading** card on Start, they found it but not by browsing folders. Mark **Fail** and tick the box on the sheet. After the task say: "Thank you. Let's look for it once more, this time through your files and folders." Let the clock run. If they then find it through Files and folders, mark **Help** and write down both routes.

### Task 3: find a decision and confirm it

**Read:** "In this conversation, the club agreed on a day for their plant sale. Please find the place where they agreed on it, and make sure POII counts it as decided."

**What they should find.**
1. The conversation opens as a chat (heading: "Plant sale chat.md"), every message shown, with the line "To mark a decision, select its words and choose Decision." above the text. Message 3 from "Mira" holds: "Agreed: the plant sale will be on Saturday 14 June, from 10:00 to 14:00, in the village hall."
2. They **select** those words (on a computer, drag with the mouse; on a phone, press and hold a word, then drag the handles). A bar appears at the bottom of the screen: "Mark the selected words as", with **Fact**, **Requirement**, **Decision**, **Open question**, **Label**, and a link "Add as evidence to an existing record…". On a computer a box "How marking works" is beside the text.
3. They choose **Decision**. The card "Mark this passage" opens: "It is a: Decision", "Short title" (already filled in from the passage), "Who said it", and the button **Save for review**.
4. They press **Save for review**. The notice says "Saved for review and marked in the text. Nobody has confirmed it yet." The mark's card now offers **Confirm** (with "Note (optional)"). Nothing else is decided yet, so the card asks nothing about replacing. From now on the hint line is gone, and the messages without marks fold away (see task 4).
5. They press **Confirm**.

**Success on screen.** The notice "Confirmed. Your name and the time were recorded with it." and the passage in message 3 marked as a confirmed decision. Start's card "What's decided now" also lists it.

**Notes.**
- No AI is on, so the conversation shows no suggestions: they must find the sentence themselves. The only hints in the product are "How marking works" and "What to do first" on Start. Give no other.
- Fail cases: they stop after **Save for review** and say they are done; they choose another kind than **Decision**; they mark the Sunday message; they press **Reject**. Say only "Tell me when you think you are done." Do not say it is wrong.
- Whether they say "Saturday" or "14 June" does not matter; what counts is that the right passage is a confirmed decision.

### Task 4: replace the earlier decision

**Read:** "Later in the conversation the club changed its mind about the day. Please find where, and tell POII that the new decision replaces the earlier one."

**What they should find.**
1. Message 7 from "Mira" holds: "Change of plan: the plant sale moves to Sunday 15 June, from 10:00 to 14:00, in the village hall. This replaces the Saturday date."
2. Message 7 is folded away. Since the first mark in task 3, the messages without marks are folded, and a line such as **Show 5 messages without marks** stands where they were. Message 7 is in the fold below message 3. They open that line (it then reads "Hide …") to see the messages.
3. They select it, choose **Decision**, and press **Save for review**, as in task 3.
4. The card for the new mark now has a section **Does it replace an earlier decision?**, in sight, above the Confirm button. It reads:
   - the line "Choose it, then confirm. The earlier decision stops counting as decided; it is kept, with its history.";
   - under **It replaces**, the Saturday decision as a choice (its short title and "Decided" with the day);
   - the box "Why it replaces it (optional)";
   - the button **Confirm, and it replaces an earlier decision**.

   Below the section is the line "If it replaces nothing:" and the plain **Confirm**. With more than five decisions in force, a box "Find the earlier decision" with **Find** is added; in a clean workspace there is only the one. They choose the Saturday decision and press **Confirm, and it replaces an earlier decision**. The reason may stay empty.

**Success on screen.**
- The notice "Confirmed, replacing the earlier decision you chose. Your name, the time and any reason you gave were recorded; the earlier decision is kept for history and no longer counts as current."
- The Saturday mark in message 3 now reads **Replaced**.
- The card of the Sunday decision has a line "Replaces" naming the Saturday decision.

**Notes.**
- **On a phone**, the mark's card is a sheet over the bottom of the screen, covering the tab bar. After task 3 it is still open. They may need to close it to see the text and folds, using **Close** (between "Previous mark" and "Next mark") at the foot of the card. Note it if they are stuck behind it; do not tell them.
- **A plain Confirm on the Sunday decision** confirms it but does not by itself replace the Saturday one. The notice then reads "Confirmed. Your name and the time were recorded with it. Does this replace an earlier decision?", with the link **Choose which**.
  - **Pass**, with a note that it was the long way round, if they follow that link, choose the Saturday decision under "Does it replace an earlier decision?" and press **Confirm as replacing it**. The success screen is then the same as above. POII keeps the plain confirmation in the history, shown as replaced, and confirms the Sunday words again as the replacement.
  - **Fail** if they stop after the plain Confirm. Both then count as decided, and task 5 will show two dates. Tick the box either way.
- The other route is the link "Write a replacement" in the Saturday decision's card (page "Replace: …"). It saves a replacement for review (notice "Replacement saved for review. The record it replaces stays current until someone with authority confirms the replacement."). If they stop there, mark **Fail**; if they go on and confirm it, **Pass**, with a note that it was the long way round.
- Do not tell them an earlier decision has to be confirmed first. They did that in task 3.

### Task 5: find the current picture

**Read:** "Last thing. Please show me, in POII, what is decided right now. Tell me what day the garden club's plant sale is on."

**What they should find.** The menu item **The current picture** (the phone tab reads "Picture"), the link "See the whole picture" in the "What's decided now" card on Start, or "Open the whole picture" beside the reading view. The page "The current picture" has the sections **Decided now**, **Still open**, **Waiting for review** and "What changed since …". Under "Decided now" is one decision, the Sunday one, with the line that it replaced the Saturday decision. The Saturday decision is not listed as current.

**Success on screen.** They are on "The current picture" and say "Sunday 15 June" (or "the Sunday") as the answer, read from the page.

**Notes.**
- **On a phone**, the Sunday decision's card is still open after task 4. It covers the tab bar, "Picture" included, so they must close it first (**Close**, at the foot of the card). If they look for the tabs and cannot see them, write down how long it took them to find the way.
- If they open **Current decisions** (under More) or the "What's decided now" card on Start, they have the same answer in another place. The ADR names the current picture, so mark **Pass** only if they reach a page that shows what is decided now and say the right day, and write down the route.
- If they say "Saturday", mark **Fail**: the two decisions were not linked in task 4, or they misread the page.

### Ending

When they say they are done with task 5, or when the stopwatch reaches 10:00:

- Stop the stopwatch. Write down the time and the task they were on.
- If the time ran out, say: "That is the time we had planned. Thank you, you have been very helpful." Let them finish the task they are in if they wish; write "Time" for the task, and do not count it as within time.
- Ask the four questions at the foot of the record sheet. Do not correct their answers.
- Thank them and tell them what happens to what they said (section 6). Switch off any recording.

## 5. What to observe and record

Fill in one [record sheet](first-use-test/record-sheet.md) per participant. For each task:

- **Time** the task ended, from the stopwatch that started at "Begin" (the task's own time is the difference from the line above).
- **Time to first click:** how long they looked before touching anything. A long wait means they could not tell where to start.
- **Errors:** wrong clicks and dead ends (screens opened and left; folds opened and closed).
- **Asked for help:** each question, and each moment you had to hold back an answer.
- **Result:** Pass, Help, Fail or Time.
- **The moment they got stuck:** which screen, and what they were reaching for.
- **Their words:** what they said, as close as you can get, with no name in it.

Tick the "checks" list on the sheet as well; it is built from the places where a step can go another way. Also write down: where they look first on Start (the three cards, the menu, or the sample button); whether they read the lines above the buttons; whether a word means nothing to them (for example "Never sent to AI", "Saved views", "Open question"); whether they ask "Did it save?"; and, on a phone, whether the phone's own copy menu covers POII's bar at the bottom, and whether an open mark card hides the tab bar from them.

## 6. Privacy and consent

**Participants are numbered, never named.** The record sheet has no name field. Write "P1", "P2" and so on. Do not keep a list that links a number to a person.

**Nothing about the participants goes into this public repository.** No sheets, no notes, no quotes with names, no screenshots of their screens, no recordings. The sheets and notes stay in the owner's private notes. The only thing from the test that goes into the repository is the **anonymous totals** in `docs/release-one-status.md` (section 8). Issues opened because of the test carry no names either (section 7).

**No recordings without consent.** Take no audio, video or screen recording unless the person said yes to that, before the session. Notes by hand need a yes too. If a person says no to both, they still do the tasks and you note only the times and results.

**Read this to each participant and ask for a spoken "yes" (or a tick on the sheet):**

> "I will write down how long each step takes and what you say. I will not write your name. If you agree, I will also record the screen and your voice, only so that I can check my notes afterwards. Nothing you do or say will be shared with your name on it. What I keep stays private with me; only counts, such as how many people finished, will be published. The material you work with is made up, and it is deleted after the session. You can say no to the recording and still take part. You can stop at any time and ask me to delete what I have of yours."

No real data: the conversation is made up, and nobody pastes, types or opens anything of their own. If they start to, stop them and delete the workspace afterwards.

Recordings, if any, stay on the owner's own computer, not on a shared drive or in a chat, and are deleted once the findings are written (section 8).

## 7. Reading the results and what counts as a fail

**A person passes** when all five tasks are Pass, within 10:00 in total, with no help moments. One Help, Fail or Time on any task means that person did not pass.

**The test passes** when at least 4 of 5 participants pass and no step fails for two or more people. (Proposed. The owner confirms or changes this before the first session; the ADR gives the tasks and the 10 minutes, not a number of people.) If every phone participant fails the same step, treat the test as failed even if 4 of 5 passed.

**Turning what you saw into issues.** After the last session, go through the sheets and sort what you saw:

1. A **finding** is a step where two or more people got stuck, or one person failed, or one person lost more than a minute. Group the same stuck moment from different people into one finding.
2. For each finding, open one issue in plain words, with no names: the task and step; what happened ("3 of 5 looked for the replace option under 'Confirm' and pressed the plain button"); the devices (phone or computer); a short phrase of what people said; what the screen says now; and, if you have one, a suggestion. Give a severity: **blocks** (a task failed because of it), **slows** (done, but after a wrong turn), or **annoys** (they said so, but it cost no time).
3. Mark the issues with the test and the version tested, so a re-test can find them.
4. Fix, then run a new round of 5 people who have not taken part. The first round's people have seen POII now.

The owner decides whether a finding means a change in the product, a change in words (labels live in `apps/web/src/lib/labels.ts` and `docs/glossary.md`, and change in both together), or nothing.

## 8. Afterwards

### Delete the test workspace and its data

After each session, and again when the last session is over:

1. Stop the web app and the API of the throwaway install (Ctrl+C in each of their two terminals). http://localhost:3100 should then no longer open.
2. Drop its database. For the local install, in the folder of the normal install (section 3, step 1): `docker compose exec postgres psql -U poii -d postgres -c "DROP DATABASE IF EXISTS poii_firstuse WITH (FORCE)"`, using the name you created in section 3. Delete the storage folder you gave it (`POII_STORAGE_LOCAL_DIR` in `.env.firstuse`). Never drop the normal `poii` database, and never run any of this against staging.
3. Delete the copy of `Plant sale chat.md` from the test device (also from Downloads and the trash), and clear the browser's history and cookies for the test address.
4. Delete any backup made on the Backup page for the test: a backup is the whole workspace, readable.
5. Delete any recordings once the findings are written. Keep paper sheets only until the totals are entered, then shred them, or move them to the owner's private notes. Never here.

If, against this advice, the test was run on staging, the throwaway material is now in the real workspace and its history. Stop and tell the builder agent before doing anything; undoing it takes a backup made before the session and the owner's go-ahead (`runbooks/rollback-and-restore.md` §2).

### Record the result in the repository

Only **anonymous totals** go into `docs/release-one-status.md`. Add one row named **"First-use test (ADR-0015 acceptance)"** to the ADR-0015 targets table there (columns: Area, Target, What checks it today, Where, Verdict), and fill it from the sheets:

- **Area:** First-use test.
- **Target:** people who have never seen POII, given only the Start screen and no help, bring in a conversation, find it again by browsing folders, find and confirm a decision in it, replace an earlier decision and find the current picture, within 10 minutes (owner to confirm).
- **What checks it today:** this kit (`docs/first-use-test.md`); the date of the round; the version tested; the number of participants; how many used a phone and how many a computer; how many passed all five tasks; how many passed each of tasks 1 to 5; the median and the longest total time; the number of help moments; and the numbers of the issues opened.
- **Where:** a private session, not on the live site.
- **Verdict:** covered, partly or not yet, by the owner's rule in section 7. For a round that failed, say what was fixed and when the next round is.

No names, no quotes, no times that could point to a person, no device models. Totals only.

## 9. At a glance (print for the day)

1. A clean workspace, signed in, on Start. Stopwatch at zero. Sheet and consent paragraph ready.
2. Consent, then the opening words. "Begin."
3. Tasks 1 to 5, in the exact words. No help. Write down times, stuck moments and words.
4. At 10:00, stop. Four questions. Thank them.
5. Delete the workspace and the file. Only numbers go into `docs/release-one-status.md`.
