# Screen-reader pass

How a person checks POII's web app with a screen reader. Release one's Accessibility target is WCAG 2.2 AA (ADR-0015, "Targets"). The automated checks cover what a machine can check. What a screen reader actually says can only be heard by a person. When a changed page needs a quick check of screen-reader basics by hand (ADR-0014 §5), the steps here for that page are the list.

The owner runs this pass, or asks someone who uses a screen reader every day to run it. You do not need to be a developer to follow it. Where a step needs a command on the computer, the owner can hand that one step to the builder agent. The verdict goes into `docs/accessibility-audit.md` ("What is left") and `docs/release-one-status.md` (Targets, Accessibility), and closes or updates line EA-001 of `docs/quality/experience-audit.md`.

**Version.** First written on 2026-12-06 for the old look. Rewritten on 2026-12-23 for the New look (ADR-0023) as it is on `main` `831d45c`: one menu (a side menu on a desktop, an icon rail on a tablet, a drawer on a phone), Home in place of Start, one Reader with its panel, "Search or jump to", and the wording of ADR-0023 §6. The words below were read from that build's pages (their accessible names and headings, in a browser), not guessed. Where the build may still change before release one, a step says "note what you hear" instead of quoting.

**This is the pass that counts for the verdict.** It runs on the New look. Step 17 is new: it follows a corrected source to every place a decision that rests on it is shown (EA-003).

## 1. What the automated checks cover, and what this pass adds

| Check | File | What it proves |
| --- | --- | --- |
| axe | `apps/web/test/a11y.spec.ts` | Every page in `SCREEN_PAGES` (`apps/web/test/screens.ts`), on a desktop in the light theme and on a phone in the dark theme, has no serious or critical finding. axe finds controls without a name, fields without a label, broken ARIA, low contrast, repeated ids and small targets. |
| Keyboard | `apps/web/test/keyboard.spec.ts` | The skip link, the menu (the side menu, the tablet's rail and the phone's drawer), opening a source and reaching its main action. |
| Keyboard journey | `apps/web/test/keyboard-journey.spec.ts` | The whole journey by keyboard alone, on a desktop and a phone: where focus lands after each action, that the focus ring shows, and that nothing covers it. |
| Screen sizes | `apps/web/test/screens.spec.ts` | Every page at 15 sizes, 200% zoom included: nothing cut, overlapping or scrolling sideways. |
| Sign-in | `apps/web/test/signin.spec.ts` | A wrong password, signing in and signing out, by keyboard. |

`docs/accessibility-audit.md` lists every WCAG 2.2 A and AA criterion and its check. It names a screen-reader pass as what would confirm the parts it could only review (1.3.1, 4.1.2, 4.1.3).

What no test can tell, and this pass checks:

- **What is actually said.** The words, the role ("button", "link", "check box") and the state ("checked", "expanded", "current page").
- **Whether a message after an action is spoken.** A test can see that "Saved" has the right role. Only a person hears whether NVDA or VoiceOver reads it, and screen readers differ.
- **Reading order** when you move with the screen reader's own cursor, not with Tab.
- **Whether names make sense when heard alone**, away from their place on the screen.
- **Whether choosing words in the reading view works with a screen reader running.** The screen reader keeps the arrow keys for itself until you tell it not to.
- **Touch gestures** on a phone.

## 2. Who, how long, where

### Who

A person. Best: someone who uses a screen reader every day. They notice in seconds what a beginner takes for their own mistake.

The owner can run the basic pass after about 20 minutes of practice with NVDA on any website. If you are new to screen readers, mark a doubtful result **unsure** rather than **problem**, and describe it. The builder agent can check it.

If someone else runs it, give them a number (T1, T2), never their name, anywhere in this repository. Tell them that POII is being tested, not them. No recording without their yes, as in [the first-use test, section 6](../first-use-test.md#6-privacy-and-consent).

### How long

About **2 hours** for the basic pass, once the throwaway install is running:

- about 90 minutes for steps 1 to 12 and 17, on a computer with NVDA;
- about 15 minutes for steps 13 to 15, on staging;
- about 25 minutes for step 16, on an iPhone with VoiceOver.

Each further setup (VoiceOver on a Mac, TalkBack) takes about an hour more. Someone new to screen readers needs longer.

### Where

Two places, for two kinds of step.

**Staging is the owner's real workspace.** It is one workspace, and the owner treats its data as real. A decision, a project or a share link made there stays in the real workspace and its history. Deleting a source does not delete the records that quoted it. The only way back is a restore from a backup ([rollback and restore §2](rollback-and-restore.md#2-restore-the-workspace-from-a-backup)), which needs the owner's go-ahead and stops the real site. The first-use test says the same ([section 3](../first-use-test.md#one-clean-workspace-for-every-participant)). So on staging you only read and move around.

| Safe on staging | Not on staging: use the throwaway install |
| --- | --- |
| Signing in and out of your own account; one wrong password, no more | Save source, Save for review, Confirm, Reject, and the stage buttons ("Mark as done", "Seen in practice") |
| Opening pages, the menu, folds such as "Show … messages without marks" or "Reject", and the list of keys | Create project, Create folder, File it, Take out, Make home, Rename, Move, Remove |
| Opening a mark, moving between marks, Close | Make a link, Turn off (sharing) |
| The search box, the filters, and "Show" on the current picture: they only change what is shown | Use this model, Send, Approve, Find decisions (AI): a preview is stored, a send spends money |
| Choosing words in the text, if you stop as soon as the bar "Mark the selected passage" appears | Save on the Account page, Change a limit, Invite, and anything on Backup, Tokens, People or Assistants |
| Airplane mode on a phone, to hear the offline message | Sign out on every device, or of all connected apps |

On staging, do not record the screen or your voice: the recording would hold the real workspace. Do not copy real titles or text onto the sheet.

**The throwaway install** is a local install with its own empty database and storage folder, as [the first-use test, section 3](../first-use-test.md#3-setup) describes ("A local install with its own empty database"). The builder agent can set it up. It signs you in as the owner, with no password, and AI is off. Delete it afterwards as [section 8 of that kit](../first-use-test.md#delete-the-test-workspace-and-its-data) says.

- **Sign-in** cannot be tried on it, because nobody signs in there. Step 15 runs on staging. The builder agent can also start a throwaway install with local sign-in (`POII_IDENTITY_ADAPTER=local-signin`), as the browser tests' sign-in run does.
- **AI** is off on it. The builder agent can start it with the mocked AI provider the browser tests use (`apps/web/test/clean-install.ts`, `mockAi`): it sends nothing and costs nothing. This has not been tried for this runbook.
- **A phone** reaches it only with extra setup ([first-use test, "Phones"](../first-use-test.md#phones)). Without that, the phone pass is reading on staging (step 16).

## 3. The setups, best first

| | Screen reader | Browser | Device | In the basic pass |
| --- | --- | --- | --- | --- |
| A | NVDA (free) | Firefox or Chrome | Windows computer | Yes: steps 1 to 15 and 17 |
| B | VoiceOver (built in) | Safari | iPhone | Yes: step 16 |
| C | VoiceOver (built in) | Safari | Mac | No: steps 1 to 12 again, in a fuller pass |
| D | TalkBack (built in) | Chrome | Android phone | No: step 16 again, in a fuller pass |

For every setup: write down the versions (screen reader, browser, system) on the sheet. Choose a speech rate you can follow. Keep the browser's zoom at 100%. On a computer, use a window at least 1100 pixels wide (the menu then sits on the left). Hold a phone upright. Keep one POII tab open, no more.

### A. NVDA with Firefox or Chrome on Windows

Get it free from nvaccess.org, and install it or run it without installing. It starts talking at once.

- **The NVDA key** is Insert, or the 0 key on the number pad with Num Lock off. In NVDA's settings you can make Caps Lock the NVDA key too. "NVDA+T" below means: hold the NVDA key and press T.
- **Speech Viewer:** open the NVDA menu (NVDA+N), then Tools, then Speech Viewer. A window shows as text everything NVDA says. Keep it open: you can copy exactly what you heard onto the sheet.
- **Two modes.** In *browse mode* you read the page, and letters jump to the next thing of a kind. In *focus mode* your keys go to the page, as when typing in a field. NVDA switches to focus mode by itself when you Tab into a field, and Escape switches back. NVDA+Space switches by hand. Step 5 needs this.

| Keys | What they do |
| --- | --- |
| Control | Stop speaking |
| NVDA+Down Arrow | Read from here to the end |
| NVDA+T | Say the window title (the page title) |
| NVDA+Tab | Say what has focus |
| NVDA+F7 | Elements list: the page's headings, links and landmarks |
| NVDA+Space | Switch between browse mode and focus mode |
| Tab, Shift+Tab | Next, previous control |
| Enter, Space | Follow a link, press a button |
| H; 1 to 6 | Next heading; next heading of that level |
| D | Next landmark (banner, navigation, main …) |
| K, B, E, F | Next link, button, edit field, form field |
| X, R, C | Next check box, radio button, combo box |
| L, I, T, Q | Next list, list item, table, block quote |
| Shift with any of those letters | The previous one |
| NVDA+Q, then Enter | Quit NVDA |

Anything else: the NVDA user guide (NVDA menu, Help, User Guide), for example its keys for moving through a table.

### B. VoiceOver with Safari on an iPhone

Turn it on in Settings, Accessibility, VoiceOver. First set the Accessibility Shortcut (Settings, Accessibility, Accessibility Shortcut, VoiceOver): then three quick presses of the side button turn VoiceOver on and off. Practise turning it off before anything else: with VoiceOver on, the phone answers to other gestures.

| Gesture | What it does |
| --- | --- |
| Swipe right, swipe left | Next item, previous item |
| Double tap | Activate the item (follow a link, press a button) |
| Two-finger tap | Pause or continue speaking |
| Two-finger swipe up | Read the whole screen from the top |
| Two-finger swipe down | Read from the item you are on |
| Two-finger rotation | The rotor: choose what swipe up and down move by, for example headings or links |
| Swipe down, swipe up | Next, previous item of the rotor's kind |
| Three-finger swipe up, down | Scroll down, up one page |
| Two-finger scrub (a quick Z) | Dismiss, or go back |

From Apple's iPhone User Guide, "Use VoiceOver gestures on iPhone".

### C. VoiceOver with Safari on a Mac

- **On and off:** Command-F5. On a Mac with Touch ID: hold Command and press Touch ID three times quickly.
- **The VO keys** are Control and Option together, or Caps Lock.
- **VO-Right Arrow, VO-Left Arrow:** next, previous item. **VO-Space bar:** press the item VoiceOver is on.
- **VO-U** opens the rotor. Left and Right Arrow choose a list (headings, links, landmarks, form controls), Up and Down Arrow move through it, Space goes there, Escape closes it.
- **Tab in Safari** reaches only fields until you turn on "Press Tab to highlight each item on a web page" (Safari Settings, Advanced). Option-Tab reaches every item without that setting.

Anything else: Apple's VoiceOver User Guide.

### D. TalkBack with Chrome on Android

Turn it on in Settings, Accessibility, TalkBack. The path differs a little between phone makers. Gestures in TalkBack 9.1 and later, from Google's TalkBack help:

| Gesture | What it does |
| --- | --- |
| Swipe right, swipe left | Next item, previous item |
| Double-tap | Activate the item |
| Two-finger tap | Pause or resume speech |
| Up then down; down then up | Next, previous reading control: what swipe down and up move by. On phones with multi-finger gestures also three-finger swipe down and up. |
| Swipe down, swipe up | Next, previous item by the reading control |
| Two-finger triple tap | Read from the next item |
| Two-finger swipe | Scroll |
| Down then left | Back |

Older TalkBack versions use other gestures: see Google's TalkBack help.

## 4. What to listen for: the WCAG criteria

Each step names the criteria it checks. This is what they mean here.

| Criterion | What it means in POII | A problem sounds like |
| --- | --- | --- |
| 1.1.1 Non-text content | Icons and the shapes beside a kind (Decision, Fact …) are silent, or say a name. | "graphic", "image", a file name, or the name of a symbol read out |
| 1.3.1 Info and relationships | Headings are headings, lists are lists, a table cell comes with its column, a group of radio buttons says its question, a field says its label. | A title that is not a heading; radio buttons without their question |
| 1.3.2 Meaningful sequence | Reading in order makes sense. | A card read far from what it belongs to; a speaker named after the words |
| 2.1.4 Character key shortcuts | A single letter never acts by surprise. | The page jumps when you pressed a letter for another reason |
| 2.4.1 Bypass blocks | "Skip to content" and landmarks get you past the menu. | No quick way to the page's content |
| 2.4.2 Page titled | Every page has a title ending "· POII". | No title, a wrong one |
| 2.4.3 Focus order | After an action, focus is on its result. | After a button, Tab starts again at the top of the page |
| 2.4.4 Link purpose | A link's words, with their sentence or list item, say where it leads. | Several "Details" or "Open" that sound alike and lead to different places |
| 2.4.6 Headings and labels | They say what comes next or what to type. | A heading or label that makes sense only to someone who sees the screen |
| 2.5.3 Label in name | The spoken name contains the words on the screen. | You see "Files" and hear a name without "Files" |
| 3.1.1, 3.1.2 Language | POII's own words are read with an English voice. | A wrong voice for POII's words. Known, no need to report: text brought into POII in another language is read with English rules too, because POII does not know a source's language. |
| 3.3.1 Error identification | A problem is said in words, and you can tell which field it is about. POII says a problem at the top of the form, not on the field itself. | Silence after a failed save; not knowing which field it meant |
| 3.3.2 Labels or instructions | Every field says what to type; its hint is read with it. | A field heard as just "edit"; a hint you find only by reading on |
| 4.1.2 Name, role, value | Every control says its name, its role and its state: checked, expanded, current, unavailable. | "button" with no name; a fold that does not say expanded or collapsed |
| 4.1.3 Status messages | A message after an action ("Saved", "Confirmed", "Filed") is spoken without your going to it. | Silence after an action, while the screen shows a message |

A screen reader says things in its own words ("clickable", "visited", "heading level 2"). That is not a problem. Two screen readers rarely say a page the same way, and a difference alone is not a POII problem. What matters: could you tell what is there, what it does, and what happened?


## 5. The pass, step by step

Steps 1 to 12 and step 17 run on the throwaway install with setup A. They follow the keyboard journey test: bring in a conversation from Home, read it, mark a passage, confirm it, replace it, find it again, the current picture, Files and folders, then sharing and settings. Steps 13 to 15 run on staging, step 16 on a phone. Each step says what to do, what you should hear, and the criteria it checks. Quoted words are POII's; your screen reader adds its own. Fill in the sheet (section 6) as you go.

**How pages arrive, and what you hear.** Following a link loads a whole new page. The screen reader says its title and starts at the top, or at the place the address leads to. Sending a form does not load a new page: POII shows the result in place. If the title changes, it is said once. Then POII moves focus to the message that says what happened, so the screen reader reads it.

**The conversation** is the made-up one from the first-use test: [`docs/first-use-test/sample-conversation.md`](../first-use-test/sample-conversation.md), about a garden club's plant sale. Open it in a text editor and copy its whole text. Nothing in it is real.

**The window.** On a computer use a window at least 1100 pixels wide: the menu is then a side menu on the left. Between 700 and 1099 pixels it is an icon rail; under 700, a drawer behind a menu button (ADR-0023 §2).

### Step 1. Any page: title, landmarks, skip link, the menu

**Do.** Open the throwaway install's address. Press NVDA+T. Open the Elements list (NVDA+F7) and choose landmarks. Go to the top of the page (Control+Home) and press Tab once, then Enter. Then go back to the top and Tab through the menu.

**Hear.**
- The title "Home · POII".
- Two landmarks, in this order: navigation "Primary" (the menu), then main. There is no banner and no footer landmark on the New look: the menu holds what the header and footer held.
- The first Tab: "Skip to content, link". Enter moves you into main.
- In the menu, in this order: the link "POII home"; the link "New chat"; a search landmark "Search or jump to" with its search field (and the words "Ctrl K moves here"); then a list with "Home" (said as the current page), "Waiting for review" followed by how many wait ("7 waiting"), "The current picture", "All files and folders"; a list "Projects"; a list "Recent"; the link "AI spending today USD … of …"; "AI off" when AI is off; a group "You"; a group "Theme" with three buttons "Device", "Light", "Dark", the chosen one said as pressed. The icons beside the words are silent.
- An English voice.

**Checks.** 2.4.1, 2.4.2, 1.3.1, 1.1.1, 4.1.2, 3.1.1.

### Step 2. Home

**Do.** Press H through the headings. Then press D, or the Elements list, for the regions. Then Tab through the page once.

**Hear.**
- Heading level 1: the sentence that says what POII is for ("POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.").
- Regions with level 2 headings, in the order on the screen: "Ask POII", "Where you stopped", "Since your last visit", "Bring in", "What's decided now".
- In "Ask POII": a form "Ask POII a question" with "Your question, edit", "Look in, combo box", a button named after how POII answers and the model (for example "How POII answers and the model: Find only, no AI") and "Send, button".
- In "Bring in": the links "Paste a chat", "Upload a file", "Open an export".
- A form "Try POII on a sample conversation" with "Try the two-minute sample conversation, button" and "Another sample: choosing a backup time, button" (an empty workspace only).
- **Note** whether the long heading level 1 is easy to take in when heard, and whether rows in "Where you stopped" (one link each, holding the title, where it is filed, when it was opened and its state) are too long to follow.

**Checks.** 1.3.1, 1.3.2, 2.4.6, 4.1.2.

### Step 3. Paste a chat: the form, a problem, then saving

**Do.**
1. In "Bring in", Enter on "Paste a chat".
2. With nothing typed, Tab to "Save source" and press it.
3. Paste the conversation into "Paste text or Markdown". Shift+Tab to "Title" and type "Plant sale chat". Tab to "Save source" and press it.

**Hear.**
1. "Add a source · POII"; heading level 1 "Add a source", then one sentence on what the page is for. Focus lands in the text box: "Paste text or Markdown, edit, multi line", and NVDA switches to focus mode. A form "New source", and with Tab and Shift+Tab:
   - "Title, edit", then its hint "Defaults to the file name for uploads.";
   - "…or upload a file", a button;
   - "Never send to AI, check box, not checked", then its hint "Covers this source and every record that quotes it. …";
   - a group "Origin (optional)";
   - "Save source, button" and "Cancel, link".

   Note whether the hints were read with their fields or only by reading on.
2. An alert: "That did not work. Paste some text or choose a file. Correct this and try again." and a group "Technical details" (closed). Press Tab and note where focus goes: it should be on the message or the field it is about.
3. The Reader opens: "Read · POII" or the source's title (note which), then the message "Saved. Select a passage to mark a decision.", which is a status and should be spoken.

**Checks.** 2.4.3, 3.3.1, 3.3.2, 4.1.2, 4.1.3.

### Step 4. Read the conversation in the Reader

**Do.** In browse mode, press H through the headings and D through the landmarks. Then read from the top (NVDA+Down Arrow) for a minute, and stop with Control.

**Hear.**
- A navigation "Where this source is": "Files and folders", "Not in a folder yet".
- Heading level 1 "Plant sale chat"; "A conversation brought in on …, kept exactly as it arrived."; "8 messages · Version 1 · 2 KB · 0 marked passages"; the links "Details of this source" and "Ask POII about this source"; the hint "To mark a decision, select its words and choose Decision."
- The text, an article "Source text". Each message: the speaker ("Mira", "Assistant"), its time ("2026-03-03 18:02 UTC"), then the words, in order.
- After the text, the panel: a complementary landmark "This source: the passage, the marks and the details", holding a navigation "Parts of the panel" with "This passage", "Marks 0" and "Details of this source"; a region "0 marked passages" with heading level 2 "0 marked passages"; and the line "Keys: J and K move between marks, [ and ] between sources in this folder, ? shows all keys." with "Turn the single keys off, button".

**Note.** A message has no heading of its own, so H skips over messages. Note whether moving from one message to the next was easy, and how you did it.

**Checks.** 1.3.1, 1.3.2, 2.4.2, 2.4.6.

### Step 5. Choose a passage

**Do.**
1. Tab to the text.
2. Switch NVDA to focus mode (NVDA+Space). Now the arrow keys go to POII.
3. Press Right Arrow: POII chooses the first word in view. Down Arrow moves down a line, Home goes to the start of a line, Shift+End chooses to the end of it, and Shift+Right Arrow and Shift+Left Arrow add or take back a word. Choose this sentence in message 3: "Agreed: the plant sale will be on Saturday 14 June, from 10:00 to 14:00, in the village hall."
4. Press Escape to let go, then choose the sentence again.
5. Also try NVDA's own selection: in browse mode, Shift with the arrow keys (NVDA says "selected"), then Tab. Note whether POII's bar appears that way too.

**Hear.**
- On Tab: "Source text, article", then "To mark words with the keyboard, choose them with the arrow keys, add more with Shift and an arrow key, then press Tab to say what they are. Escape lets go of them."
- While choosing: whether you hear which words are chosen. POII relies on the browser's selection, which some screen readers read and some do not. If you cannot tell which words are chosen, write it down as a problem, with what you heard.
- In focus mode on the text, the letters J and K move between marks, [ and ] between sources in the same folder, and ? opens a list of keys. "Turn the single keys off" stops them. If a letter moved the page when you did not mean it to, write it down.

**Checks.** 2.1.4, 3.3.2, 4.1.2.

### Step 6. Mark it as a decision

**Do.**
1. With the words chosen, press Tab. Tab through the bar, Shift+Tab back to the text (the words stay chosen), then Tab again to "Decision" and press Enter.
2. In the panel's card, Tab through the fields.
3. Empty "Short title" (Control+A, then Delete) and press "Save for review".
4. Type "Plant sale on Saturday" as the short title and press "Save for review".

**Hear.**
1. The bar is a region "Mark the selected passage", with a link for each kind ("Fact", "Requirement", "Decision", "Open question", "Label") and one to add the words as evidence to an existing record. The shapes before the kinds are silent.
2. The panel opens at "This passage": heading level 2 "Mark this passage", the quote (a block quote), and a form "Save the marked passage for review": "It is a, combo box, Decision", "Short title, edit" holding the passage, "Who said it, combo box", "Save for review, button". The line "The passage is in message 3, written by Mira." follows "Who said it": note whether you heard it.
3. The browser's own message, such as "Please fill out this field." Note whether it was spoken.
4. The message "Saved for review and marked in the text. Nobody has confirmed it yet." (or words that say so; note them), which has focus. In the text, the sentence now starts with a link naming the kind, its state and the title, for example "Decision, awaiting review: Plant sale on Saturday". In the menu, "Waiting for review" now counts one more.

**Checks.** 1.1.1, 1.3.1, 2.4.3, 3.3.1, 3.3.2, 4.1.2, 4.1.3.

### Step 7. Confirm it, and find a card from its mark

**Do.**
1. In the card, Tab to "Note (optional)", type "Checked with a screen reader.", Tab to "Confirm" and press it.
2. In the panel, follow "Marks 1". Find the decision, and from there its place in the text.
3. In the text, find the link "Decision, confirmed: Plant sale on Saturday" (K) and follow it. Find its card in the panel.

**Hear.**
1. "Confirmed. Your name and the time were recorded with it." (or words that say so; note them). The state now reads "Confirmed".
2. A region "1 marked passage" with the decision under its title.
3. The page goes to the mark, in the text. The card is in the panel, after the text, under a heading with the decision's title. Note whether you found it, and how long it took.

**Checks.** 1.3.2, 2.4.3, 4.1.2, 4.1.3.

### Step 8. Replace it with a later decision

**Do.**
1. Find message 7. If messages without marks are folded away behind a control such as "Show 5 messages without marks", press it.
2. Choose "Change of plan: the plant sale moves to Sunday 15 June, from 10:00 to 14:00, in the village hall. This replaces the Saturday date." (step 5), choose "Decision" and save it for review with the short title "Plant sale on Sunday" (step 6).
3. In the card, find "Does it replace an earlier decision?". First press "Confirm, and it replaces an earlier decision" without choosing anything. Then choose the Saturday decision and press it again.

**Hear.**
1. The fold says it is collapsed, then expanded.
2. As in step 6.
3. A heading "Does it replace an earlier decision?", then a sentence saying the earlier decision stops counting as decided and is kept with its history. A group "It replaces" with a radio button for "Plant sale on Saturday", not checked. "Why it replaces it (optional), edit". "Confirm, and it replaces an earlier decision, button". Then "Confirm, button" for when it replaces nothing.
   - Pressed without a choice: the browser's own message, such as "Please select one of these options."
   - Pressed with the choice: a message that it was confirmed and replaces the earlier decision, which is kept for history. The Saturday mark now reads "Decision, replaced: Plant sale on Saturday".

**Checks.** 1.3.1, 2.4.6, 3.3.1, 4.1.2, 4.1.3.

### Step 9. Find it again: "Search or jump to"

**Do.** In the menu, the search field "Search or jump to" (or press Ctrl K anywhere). Type "plant" and press Enter. Then search for "zzqqx", a word that is in nothing.

**Hear.**
- "Search · POII"; heading level 1 "Search"; a search landmark "Search sources and records" with its field and "Search, button"; a region "What this search covers", which says what is left out (deleted sources, and earlier versions of a source).
- Regions with level 2 headings and their counts: "Jump to (…)" (pages and items whose names match) and "What was said (…)" (passages and records). Each result is a link that names what it is, with its kind and state in words.
- For "zzqqx": a sentence that nothing was found for "zzqqx".

**Checks.** 1.3.1, 2.4.2, 2.4.6, 3.3.2.

### Step 10. The current picture

**Do.** In the menu, "The current picture". Press H through it, and Tab through the form at the top. Then press Enter on the Sunday decision.

**Hear.**
- "The current picture · POII"; heading level 1 "The current picture".
- A form "What the picture shows" with a group "When" ("As of today" checked, "As it was on" not checked), the day field and "Show, button".
- Regions with level 2 headings: "Decided now", "Still open", "Waiting for review" and "What changed since …". **Each heading carries its count.** On `831d45c` the count follows the words with no space in the accessible name ("Decided now0"). Note exactly what you hear: if it sounds like one word ("now-zero") or the count is unclear, write it down as a problem against 2.4.6.
- Under "Decided now", one decision: "Plant sale on Sunday". The Saturday decision is not under "Decided now".
- After Enter: "Record · POII", heading level 1 "Plant sale on Sunday", "Confirmed".

**Checks.** 1.3.1, 2.4.4, 2.4.6, 4.1.2.

### Step 11. Files and folders

**Do.**
1. In the menu, "All files and folders". Make a project: open "New project", press "Create project" with the name empty, then type "Garden club" and create it.
2. Open "New folder", type "Plant sale", create it.
3. Go back to "Files and folders", then the saved view "Not in a folder yet", then the source "Plant sale chat".
4. File it in "Garden club › Plant sale" and make that project its home.

**Hear.**
1. "Files and folders · POII"; heading level 1 "Files and folders"; a navigation "Projects, folders and saved views" with level 2 headings "Projects and folders" and "Saved views"; a region "Everything" with a group "Which files to show", a search "Filter by title" and a navigation "Pages of this list".
   - Empty name: the browser's own message, such as "Please fill out this field."
   - Created: a message that the project was created, and heading level 1 is now "Garden club".
2. A field named for the new folder in Garden club; then a message that the folder was created.
3. "Not in a folder yet", said as current, and the list of items.
4. "File it in, combo box", with the choices grouped under each project's name. The sign › between "Garden club" and "Plant sale" may be read by a name of its own: note what you hear. Then a message that it was filed and that the source itself did not change.

**Checks.** 1.3.1, 2.4.3, 2.4.4, 3.3.1, 4.1.2, 4.1.3.

### Step 12. Sharing

**Do.**
1. Open the record "Plant sale on Sunday". Find "Share by link" (a level 3 heading) and follow "Share…".
2. Tab through "Make a link" and press it. Then press "Copy the link".
3. Open the link in a private window (Control+Shift+P in Firefox, Control+Shift+N in Chrome) and read it. Close that window.
4. Back in POII, in "Links to this", open the link's own page and press "Turn off".

**Hear.**
1. "Shared links · POII"; heading level 1 "Share: Plant sale on Sunday"; heading level 2 "Make a link".
2. "The link works for, combo box, …"; "Include never-send material, check box, not checked", followed by its warning; "Make a link, button".
   - After "Make a link": a message that the link will not be shown again. It is a status message, so it should be spoken where you are. Note whether it was, and where focus is now.
   - "Share link, edit, read only" holding the address, and "Copy the link, button". After pressing it, the button says "Copied": note whether that is spoken.
   - "Links to this", heading level 2, and a table. With NVDA's table keys, each cell should come with its column's name.
3. The title "Shared from POII"; no menu; the record's story.
4. "Turn off, button". Afterwards, a message that the link no longer opens, for anyone. Note where focus went.

**Checks.** 1.3.1, 2.4.2, 2.4.3, 4.1.2, 4.1.3.

### Step 13. Settings

**Do.** On the throwaway install: in the menu's group "You", open "Account" (or the address `/account`). Move through the group "Open POII on". Choose "Files and folders" and press "Save"; then choose "Home" and save again. Then, on staging as well, read "AI spending" (the menu's "AI spending today" link), "People" and the connector settings, without pressing anything on staging.

**Hear.**
- "Account · POII"; heading level 1 "Account"; heading level 2 "Where POII opens"; a form "Where POII opens" with a group "Open POII on" and a radio button for each place, "Home" among them, the chosen one checked.
- "Save, button"; after saving, a message saying where POII now opens.
- On staging also the ways to sign out. Do not press them.
- On the other pages: a level 1 heading named like the link that led there; tables with column headers; every field with its label; every button with a name that says what it does.

**Checks.** 1.3.1, 2.4.6, 3.3.2, 4.1.2, 4.1.3.

### Step 14. Asking POII, and the AI pages if they can be reached

**Where.** On the throwaway install with AI off, "Find only, no AI" works and costs nothing. On staging, where AI is set up: reading only.

**Do.**
1. In the menu, "New chat". Type "When is the plant sale?" into "Your question" and press Send with "Find only, no AI".
2. Move through the answer and open one citation.
3. Only with AI on: from the Reader, "Ask POII about this source", and look at "Check before it is sent" without sending (on staging, send nothing).

**Hear.**
1. "Ask POII · POII"; heading level 1 "Ask POII"; regions "Ask a question" and "Your chats".
2. The answer, each statement with its label, and each citation as a link naming the source and its version. The citation opens the Reader at the quoted passage.
3. "Check before it is sent": what will be sent, how POII asks, and what is left today. With AI off: a message that says so, and nothing to press.

**Checks.** 1.3.1, 2.4.4, 2.4.6, 3.3.2, 4.1.2, 4.1.3.

### Step 15. Sign out and sign in (staging)

**Do.** In the menu's group "You", sign out of this app only. On the sign-in page, press H, then Tab through it. Type your login and a wrong password, once, and press Enter. Then type the right password and press Enter. If the sign-in page offers AccessLobby, read that button too, without pressing it unless you use it.

**Hear.**
- "Sign in · POII". No menu: no navigation landmark before signing in. Heading level 1 "Sign in". At the foot, the small theme switch (a group "Theme").
- A form "Sign in": the login field, the password field, "Sign in, button".
- The wrong password: an alert that the login or password is wrong. Focus stays in the password field. A few more wrong tries in a row make POII ask you to wait: stop at one.
- Signed in: the page you came from, and its title.

**Checks.** 1.3.1, 2.4.2, 3.3.1, 3.3.2, 4.1.2, 4.1.3.

### Step 16. A phone: VoiceOver on an iPhone (staging, reading)

**Do.** In Safari, signed in to staging, phone held upright:
1. On Home, read from the top (two-finger swipe up).
2. Find the menu button at the top, open the menu, move through it, close it.
3. In the menu, use "Search or jump to".
4. Open "The current picture", then a decision.
5. Open a source in the Reader. Use the rotor to move by headings. Open a mark (its link in the text), read its card, close it.
6. Try to choose words in the text with whatever VoiceOver offers. Stop as soon as the bar "Mark the selected passage" appears; on staging, choose nothing in it.
7. Turn airplane mode on for a moment, then off again.

**Hear.**
1. Heading level 1, the sentence of what POII is for; then the regions of step 2.
2. "Open the menu, … waiting for review, button": the count is said in words. In the open drawer, "Close the menu, button" and the menu of step 1. Note whether VoiceOver moves into the drawer, and whether it stays in it until closed.
3. The search field "Search or jump to".
4. As in step 10.
5. On a phone the panel is a sheet over the bottom of the screen. In reading order it comes after the text. Note whether you can reach it and close it.
6. If VoiceOver gives no way to choose words in the text, write it down as a problem: it would stop a blind person from marking a decision on a phone.
7. A message that the device is offline and that changes need a connection to POII. Note whether it was spoken without your going to it.

**Checks.** 1.1.1, 1.3.2, 2.5.3, 4.1.2, 4.1.3.

### Step 17. A corrected source (throwaway install)

This follows one correction to every place a decision rests on it (`docs/quality/experience-audit.md`, EA-003). The browser test `apps/web/test/correction.spec.ts` checks the same places by their words; this step checks what is heard.

**Do.**
1. Open "Plant sale chat" in the Reader. Open the panel's "Details of this source" and find "Add revision". Paste the conversation again, but change message 7 so it no longer says "Sunday 15 June" (for example "Change of plan: the date is still open."). Add the revision with the note "Corrected".
2. Open the record "Plant sale on Sunday" (from "The current picture" or Search).
3. In "Where it came from", follow "Read it where it was said".
4. Open "Plant sale chat" again from the menu's "Recent" or Files and folders: the newest version.
5. Search for "Sunday".

**Hear.**
1. A message that the revision was added, and "Version 2" in the Reader's line under the title.
2. Under "Where it came from", the quote, then "Said by …", the link "Read it where it was said", and "not found in the newest version of the source". This must be heard: a decision whose words are gone must say so.
3. The Reader at the version the quote is from: the line under the title says "(an earlier version)", and the quoted words are in the text.
4. The newest version: the words are not in the text. The panel says "1 passage quoted from another version". Note whether that is clear when heard.
5. The record "Plant sale on Sunday" is still found; the source is not found by "Sunday" in its current words.

**Checks.** 1.3.1, 2.4.4, 2.4.6, 4.1.2, 4.1.3.

### Further setups

In a fuller pass, repeat steps 1 to 12 and 17 with VoiceOver on a Mac (setup C) on the throwaway install, and step 16 with TalkBack (setup D). Repeat a step with a second setup whenever the first gave an unsure result.

## 6. The record sheet

Copy this into the owner's private notes, one sheet per tester and setup, or print it. **Never write the tester's name on it.** On staging, write "[title]" for a real title and "[text]" for real text.

| | |
| --- | --- |
| Tester (a number, T1, T2 …) | |
| Date | |
| Version tested (the footer of every page: "Version …") | |
| Setup (A, B, C or D) | |
| Screen reader and its version | |
| Browser and its version | |
| Device and system | |
| Where (throwaway install or staging) | |

| Step | Setup | What was heard | Pass / problem / unsure | Note |
| --- | --- | --- | --- | --- |
| 1. Title, landmarks, skip link | | | | |
| 2. Home | | | | |
| 3. Paste a chat, a problem, saving | | | | |
| 4. Read the conversation | | | | |
| 5. Choose a passage | | | | |
| 6. Mark it as a decision | | | | |
| 7. Confirm, find a card from its mark | | | | |
| 8. Replace it | | | | |
| 9. Search or jump to | | | | |
| 10. The current picture | | | | |
| 11. Files and folders | | | | |
| 12. Sharing | | | | |
| 13. Settings | | | | |
| 14. Asking POII, the AI pages | | | | |
| 15. Sign out and sign in | | | | |
| 16. A phone | | | | |
| 17. A corrected source | | | | |

- **What was heard:** the words, as near as you can. NVDA's Speech Viewer lets you copy them.
- **Pass:** you heard what the step says, or words that meant the same.
- **Problem:** something missing, wrong or confusing, or nothing at all.
- **Unsure:** it may be the screen reader, or the keys you used. Describe it.
- **Note:** the keys or gestures you used, and anything else you noticed.

## 7. Reporting a problem

Open one issue per problem, in plain words. A builder agent should be able to find and fix it from the issue alone. The owner opens the issues, or hands the sheet to the builder agent, which opens them.

```
Screen-reader pass: <page> – <what went wrong, in a few words>

Page address: the part after the host, for example /sources/<id>/read?mark=<id>
Step: <number> of docs/runbooks/screen-reader-pass.md
Version: <the footer's "Version …">
Setup: <screen reader and version>, <browser and version>, <device and system>; browse mode or focus mode; window width or phone
What I did: <the keys or gestures, in order>
What I heard: "<the words>" (or: nothing)
What I expected: "<the words from the step>"
WCAG: <the criterion, if you know it>
Severity: blocks / slows / annoys
```

- **Blocks:** the step could not be done.
- **Slows:** it was done, after a detour.
- **Annoys:** it was done, but something was said wrongly, twice, or too much.

The issue is public. **No names. No real titles or text from staging** (write "[title]"), no search words in an address, no screenshots of staging, and no NVDA log from a session on staging.

## 8. Afterwards

- **The result.** The builder agent adds a line to the Accessibility row of `docs/release-one-status.md` and to "What is left" in `docs/accessibility-audit.md`, and updates line EA-001 of `docs/quality/experience-audit.md`. The line holds the date, the version, the setups, how many steps passed, and the numbers of the issues opened. No names.
- **After fixes.** Run the steps that had problems again, with the setup that found them.
- **Clean up.** Delete the throwaway install as [the first-use test, section 8](../first-use-test.md#delete-the-test-workspace-and-its-data) says. Turn VoiceOver or TalkBack off. Keep the sheets in private notes until the issues are open, then delete them.

## 9. At a glance

1. Throwaway install running. NVDA with the Speech Viewer open. Sheet ready.
2. Steps 1 to 12 and 17 on the throwaway install, with NVDA.
3. Steps 13 to 15 on staging: read, sign out and in. Nothing saved on staging.
4. Step 16 on an iPhone with VoiceOver, on staging: read only.
5. One issue per problem: no names, no real content. The totals go into `docs/release-one-status.md`.
