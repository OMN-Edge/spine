# Scenarios

How Spine is meant to be used, with the checks that say a scenario works. Not a formal specification: each scenario is a goal, the steps a person takes, and what must be true at the end. If a scenario and the app disagree, one of them is wrong; fix whichever it is.

**People:** the **owner** (you, with an account), a **recipient** (a doctor with a share link and no account), the **operator** (whoever runs the Pi), and a **second user** (another account on the same instance, who must never see the owner's records).

**Status** shows how much each scenario has been checked:

- **auto**: automated tests cover it (named where useful).
- **hand**: checked by hand in the running app, with the model replaced by a fake server.
- **live**: run against the real model and PDFs by the integration suite (`npm run test:integration`, [testing.md](testing.md)), with the file named. What a real model returns is checked for what must hold whatever its words; wording and screens are not.
- **not built**: described because it is wanted, but it does not exist.

---

## 1. Getting in

### 1.0 Find out what Spine is, before signing in
Someone with no session opens the site's address and reads what Spine does, for whom, how the records are protected and who can see what, before deciding to try it.

- The front page is six sections, each a heading, a picture and a line or two, and what it leaves out is one link away on the page that says it in full. It opens on an invented lab report in a language the reader of the screens would call foreign (Romanian, and Italian on the Romanian page) and, under it, what was read from it in the reader's own language, with the page each value came from; the other languages are buttons, and choosing one rewrites the names, the mark for a low value and the numbers as that language writes them. Then: one value from five reports of three clinics drawn over the years against the range printed on them (How Spine works), a share link's slip with one episode ticked (named by its clinic and dates, with the documents it holds) and the documents left out, the language and the day it ends (For doctors), the drawing of a record sealed on the device and kept sealed on the server (How your records are protected, Who can see what, Security checks), and three people's records kept apart with an emergency card (Spine for families, The emergency card).
- `/` with no session shows the front page (`pages/Landing.tsx`), not the sign-in form; with a session it shows the Timeline. `/login` is unchanged, and the logo on the sign-in card leads back to the front page.
- The front page leads to three pages of detail in the same header and footer (`components/PublicPage.tsx`): how Spine works (`/how-it-works`), how records are protected (`/protection`, with the algorithms, the levels of keys and what "sealed" means on `/encryption`) and Spine for families (`/families`), beside For doctors and, where there are plans, Plans and prices. How it works is the four things a person does with a document (add your papers, check what was read, find and ask, share with a doctor), named in a line at its top: each is a heading, a sentence or two and a picture, with the detail folded under it, and a link to a folded part opens it. The folded text is the help the assistant gives (`core/src/help.ts`), word for word where that already says a thing. The page on protection says who can see what before it says how. The page for families says each age of a child once, on a line of those ages, and then what an adult's records need, which is no ages: a person in the account, or their own account that lets this one in. Each page of detail ends on the same closing, the demo first.
- For doctors (`/for-doctors`) is for the doctor a link was sent to: a drawing of the page that opens, here for a reader of Italian, beside the four things a doctor asks before opening it (no account, the documents in their language with the original a tap away and a translation that is a machine's and not a certified one, only what the patient chose, and that the patient sees the opening), then what Spine is.
- The language in the header is its own name and an arrow, and its list is the four languages the screens are written in. A legal text is in English, and a line above it says so to a reader of another language.
- Under the headline, before its button, it says what Spine is and is not: software for keeping, organising and sharing your own documents, which does not diagnose and does not give medical advice. Who can see what is on `/protection`, which the front page links to by name.
- The first step it offers is the demo. Sign in is always in the header, and Create an account (or Ask for an account) appears only when the instance's registration allows it (`GET /api/auth/options`).
- It makes no claim the code does not hold: the relay is described as not storing or logging, not as unable to see; the front page says nothing of an audit, and `/encryption` says that Spine's code has not yet been audited by an independent firm; what Spine is not for is the purpose text, linked in the footer; there are no invented figures, logos or testimonials.
- It loads nothing from another host (the fonts ship with the app), reads in English, Romanian, French and German, in a light and a dark theme, and does not scroll sideways on a phone.

Status: auto (`web/src/pages/public-pages.test.tsx`: each page's title, the shared header and footer, the demo first, no sign-up or prices before the instance says so, the help text word for word, the front page's six sections and its count of words, the four steps of How it works with their pictures, folds and count of open words, the page for doctors and its drawing in two languages, one closing a page, the line above a legal text; `LanguageSwitcher.test.ts`: which languages each place offers; `scroll-to-hash.test.ts`: a link opens a folded part); hand (2026-11-24, the built app in headless Chrome at 1440 and 390 px, in English and Romanian, light and dark: How it works, For doctors, Families and Protection, none scrolled sideways, and a link to a folded part followed from the front page).

### 1.0a Try the app without an account
Someone with no account wants to see what the app looks like with records in it, and perhaps with a document of their own, before signing up.

- The front page offers Try the demo. It opens the timeline with the sample archive (Romanian documents, with their translations and episodes in the interface language) and a banner saying it is a demo with invented records and that nothing there is saved, with the way to an account beside it: Create an account where anyone can sign up, Ask for an account where the operator approves each one, Sign in where the operator makes them.
- Above the demo's timeline, where an account has its first steps, a card says what to try, each line a row to tap: open a blood test and see what was read from it (the newest laboratory result), follow one value from one blood test to the next (the value measured most, drawn on Trends), and, where uploads are on, add a document of one's own with the limits said. A line is left out where the records have nothing for it. The demo answers no question and makes no link, so the card offers neither; it says sharing needs an account and leads to how sharing works. Hide puts it away for the tab.
- Everything that reads works: the timeline, a document's page with its image and values, review and editing, episodes, trends, doctors, the library and search. There is no Scan, Reminders, Share links, emergency card, Account or Read again. The assistant can be seen but not asked: its panel shows one question already answered from the demo's documents, and its box is turned off.
- Where the operator has set `SPINE_DEMO_UPLOADS=on`, Upload is there too. Before the first file it says what happens to the files (read on the device where it can, the result sent to the model through the relay, which does not store or log it; nothing kept) and asks the visitor to agree. It takes up to three files and reads the first five pages of each (both settings); a zip is refused. Past three, it says that is the most the demo takes and points to an account.
- With files of their own, the banner offers Create an account to keep them (Sign in to keep them where registration is the operator's), and leaving the page asks first. Keeping them holds them in this browser for a day at most; once signed in, the account is offered them until it takes one of the two: Add to my records restores them with no model call, Discard deletes them.
- Leave the demo, a reload, or Sign in ends it, and nothing of it is kept unless the visitor chose to keep their files; the server receives none of the sample records, makes no account and keeps nothing. What is read from a visitor's own files passes through the relay to the model, and the relay stores none of it (SECURITY.md **M-39**).

Status: auto (`local-app`, `upload`, `pipeline`, `demo-relay`, `relay`, `GuideTip`, `DemoBanner`, `DemoAsk`, `demo-carry`); in a real browser: `check:app` (opens it with no account, sees the records, opens a blood test from the card's first line and a chart of three points or more from its second, opens a document, finds the camera not offered and nothing of the records at the server, the demo gone after a reload; agrees, uploads a 7-page file and sees only 5 pages read, reaches the limit at three, keeps them, signs in to a new account, adds them, and finds them there after a reload). Screens: hand (headless Chrome at 1280 and 390 px: timeline, a document, trends, doctors, search, review, episodes, library; at 1280 px the consent, the limit and the offer to add).

### 1.0b Put Spine on the home screen
Someone adds the site to their phone's home screen (Safari: Share, Add to Home Screen; Chrome: Install app) and opens it from there like an app.

- The icon is Spine's logo on the paper colour (`web/public/icons/`): iOS takes `apple-touch-icon.png` and the title from the page's head, other systems the manifest (`manifest.webmanifest`), with a maskable icon that survives a round crop.
- It opens full screen at the front page or the Timeline, with no browser bar.
- On iOS the home-screen copy keeps its own storage, apart from Safari's: it asks to sign in once, and a light or dark choice made in Safari does not carry over.
- There is no service worker: nothing works offline, and every launch loads the current version.

Status: auto (`web/src/build/home-screen.test.ts`: the page, the manifest and the images agree); Chrome reads the manifest with no error and reports the site installable.

### 1.1 Sign in
The owner opens the site, chooses Sign in, enters their email and password, and lands on the Timeline.

- A right email and password signs in; a wrong password and an unknown email give the same answer in the same time.
- Repeated failures are slowed down, per source and across the whole instance.
- With two-factor on, the password alone does not sign in: a six-digit code (or a recovery code, once) is also needed. Where the code comes by mail, the screen says so and that it works for five minutes, and Send a new code mails another when the message did not come: the earlier one stops working, and after three more no further code is sent, though the last one still works.
- Every refusal is said in the page's own sentence, in the reader's language: which step it is about and what to do next. An account that waits for approval is told so as a notice, not as an error, and no time is promised.
- The logo on the screen that asks for the password to open the records leads to the front page (`/home`), still signed in and the records still closed. There, "Open your records" stands in place of signing in and of the demo, and leads back. The site's own address goes straight to the password.
- Every API route that reads or changes an account's data refuses a visitor with no session. The routes open without one are for what comes before a session or needs none: signing in, signing up, confirming an address and recovering an account, letting in a new device, the note of an invitation (to whoever holds its code), what the public pages read (prices, legal texts, trust anchors), the waitlist, the demo's pass to the relay, the link that stops a kind of mail, the payment provider's signed messages and the public side of a sealed share. The app's pages open for anyone but show no record until the vault is unlocked.
- Only a key that does not open is told as "That is not your password". When the password was accepted and the records still do not open, the screen says which part failed (the vault could not be reached, or the records could not be loaded on this device), says the password is not the cause, and offers Try again and a short report to copy for support: the time, the build, where the core stopped and the error's text, with no record, address or key in it.

Status: auto (`auth`, `second-factor`, `email-second-factor`, `isolation`, `open-failure`, `UnlockScreen`, `auth-errors`).

### 1.2 Forgotten password
The owner asks for a reset. With a mailer they get a link by email; without one, the operator produces a one-time link.

- Asking for a reset looks the same whether or not the address has an account.
- The link works once, and carries its token in the part of the URL the server never sees (the fragment, which a browser does not send).
- A new password signs out the owner's other sessions and removes the account's passkeys.
- An account with two-factor on is asked for a code from its authenticator, or a recovery code, with the new password; a wrong code leaves the link good, and five attempts at a link in ten minutes stop it. The owner is mailed that a reset was made, with the step to take if it was not them (the mailbox's password first); a reset that erased the records has a mail of its own, "Your records in Spine were erased".
- The mail has no document content and no clinical words.
- For an account with a vault the page asks for the **recovery kit** and a new password: the kit opens the account key on the device, which is sealed again under the new password, and the records stay readable. A mistyped kit is caught by its check characters; a kit from another account does not open this one.
- Without the kit the page says that the records cannot be opened by anyone, and offers to start empty: every stored object is erased, and a new vault and a new kit are made. Nothing is erased before the person has ticked that they understand.
- With recovery by email turned off (1.2a) no link is mailed, and the page does not offer to start empty.
- The link alone never gives access to records: the server holds only the key sealed under the kit. Nor does it give the records new keys: the page signs such a reset with a key the kit opens, and the server refuses it without that signature. Only starting empty, above, needs no kit, and it erases the records.

Status: auto (`accounts`, `mail`, `cli`, `vault`, `reset-second-factor`, and `web/src/e2e/vault.e2e.test.ts` for the kit and the erase path).

### 1.2a Turn off recovery by email
- The account page has Recovery by email, on for every account, with one line saying what it does now and a button to turn it off or on again. Changing it asks for the password if it was not typed lately, and mails the owner.
- Off, no recovery mail is sent, and asking for one gets the same answer as for any address. A link, even one the operator issued with `reset-link`, resets only with the recovery kit; it cannot start the records over, and the page says that only the kit can reset the account.
- It can be turned off only where the kit can reset the account: the server must hold the public key that a reset made with the kit is checked against, which a vault is given when it is made. A vault older than that key is refused, and the page says why in the reader's language.
- Turned on again, recovery works as in 1.2.

Status: auto (`email-recovery`); screen: hand.

### 1.3 Turn on two-factor
The owner scans a QR code, confirms one code, and saves ten recovery codes.

- A wrong first code does not turn it on.
- Each recovery code works once.
- The same code cannot be used twice, even within its time window.
- A lost phone and lost codes are fixed by the operator, not by the owner.

Status: auto (`totp`, `second-factor`).

### 1.3a Turn on a code by email
For an account with no authenticator app. The owner enters the password, is mailed a six-digit code, and types it back.

- A wrong code does not turn it on, and five wrong ones end the attempt; a code left for more than five minutes is refused.
- From then on the password alone does not sign in: the address is mailed a code, which works once and is refused after five wrong tries or five minutes.
- The sign-ins already open on other browsers are ended, and the owner is mailed that two-factor was turned on.
- An authenticator app, once enrolled, is asked for instead and no code is mailed; the code by email is not offered while one is on.
- Turning it off takes the password. Where the operator sets `SPINE_EMAIL_2FA=required` every account with no authenticator is asked for the code and it cannot be turned off.
- A lost mailbox is fixed by the operator (`disable-2fa`), not by the owner.

Status: auto (`email-second-factor`).

### 1.4 Sign up
Only where the operator has opened registration (it needs a mail provider). A person enters an email address and a password, and is sent a link. It is three screens, each saying which of the three it is: the form, the recovery kit, and what happens next.

- Each field has its name above it, and what is wrong with it is said under it (an address that is not one, a password too short or too easy, two passwords that differ) or beside the two boxes, before anything is sent.
- The third screen says that if the address can receive mail a link to confirm it is on its way, and then what happens in order: you open the link (it works for 24 hours), you sign in. Send the link again is there for a message that did not come.
- The link's page says the address is confirmed and offers Sign in. A link that was used or is too old says so, and that signing up again sends a new one. Signing in before the address is confirmed is refused in the same words as a wrong password, with the way to sign up again under them, so nobody can find out whether an address has an account.
- Under `SPINE_REGISTRATION=approval` (a self-hosted instance open to the public, or a sandbox) the same screens say Ask for an account, the third names the step in between (the request is approved and the person is written to), and the link's page says the request waits for approval and offers no sign-in. No screen says how long approval takes. With no mailer nothing is sent, and the third screen says only that the request is in and can be used once the administrator has approved it.

- Until the link is used the account cannot sign in, and it gets no session.
- An address the operator allowed before it asked (`allow-signup`, with a mailer) is answered as any other on the sign-up page; when its link is used the account is ready and the page offers the sign-in, with no approval step in between.
- The link works once, expires, and is carried in the part of the address the server never sees. Asking for another link replaces the old one.
- A taken address, an unknown one and a verified one all get the same answer, so the form cannot be used to find out who has an account, and nothing is mailed for an address that already has an account.
- A weak password (under 12 characters, or a common word or pattern) is refused on the device, before anything is sent; a bad address creates nothing.
- The keys are made on the device, and the **recovery kit** is shown, printable and saveable, before the account is created: a person is asked to say it is stored somewhere safe, and no account exists whose kit was not shown. The page says plainly that Spine cannot recover the records.
- The server receives a value derived from the password, never the password, and sealed keys it cannot open.
- If the mail provider is down the form still answers; it does not crash.
- With registration closed there is no sign-up route at all.
- Requests are rate limited per address and per source, so the form cannot flood an inbox.

Status: auto (`accounts`, `approval`, `signup-allowances`, `vault`, `web/src/crypto`, `web/src/e2e/vault.e2e.test.ts`, `web/src/pages/getting-in.test.tsx`, `auth-errors`).

### 1.5 Change my password
On the Account page, with the current password and the new one twice.

- The current password is required, and a wrong one changes nothing.
- The new password is at least 12 characters and not easy to guess, checked on the device.
- The same keys are sealed under the new password on the device; the records are not touched and stay readable, and the old password stops opening them.
- Every other session of the owner is signed out; the one they are using stays.
- A new recovery kit can be made from the same page; the old kit stops working the moment the new one is stored, and the new one is shown before it is stored.

Status: auto (`auth`, `second-factor`, `vault`, `web/src/crypto`).

### 1.6 An account with no vault
An account the operator made, or one from before the vault, signs in and, after agreeing to the texts, is asked to choose a password and shown its recovery kit before anything else.

- The two screens say which step they are (choosing the password, then saving the recovery kit). Once the kit is saved, the records open with the password just chosen: it is not asked for again until a reload.
- The password it signed in with is replaced by the new one; the new one is not sent, only a value derived from it.
- The operator cannot choose a password for an account that has a vault; `set-password` refuses, and the way back is a reset link and the kit.

Status: auto (`vault`, `cli`); real browser (`check:app`: the records open after the kit without the unlock screen).

---

### 1.7 Passkeys
- On the account page, Add a passkey on this device asks the device for a fingerprint, face or PIN and saves a key for this site; the sign-in page then offers Sign in with a passkey, which needs no password and no code.
- Adding and removing ask for the password again and are mailed. Each device's passkey is its own entry: removing one leaves the others.
- A passkey made for one address does not work at another, and cancelling the device's sheet is not an error.
- Once a passkey is added, the page says what is known of it opening the records: that it can and how to turn that on, where the passkey said so when it was made; otherwise that it may not, as one kept by a password manager often cannot, and that Open my records with it finds out. One that is asked and cannot is told so as a notice, with what to do: add one kept by this device and remove this one.

Status: auto (`passkeys`, `Passkeys.test.tsx`, and the app check for one that can); the device's own sheet, and a password manager's in front of it: hand.

### 1.8 Letting in a new device from one that is signed in
- On the account page, Add a device (needs the password again if it was typed long ago) shows a one-time code of eighteen characters in groups, and a QR code that opens the pairing page with the code after the `#`. It works once and for ten minutes; showing another replaces it.
- On the other device, the sign-in page's Use a code from another device takes the code (case, dashes and spaces do not matter, and a mistyped character is caught at once). It then waits.
- The first device is told that a browser is asking, and shows which browser and which country; only Approve lets it in, and approving needs the password lately typed. Refuse sends nothing, and the code is spent.
- Once approved, the new device opens the same records without the password typed on it. After a reload it asks for the password or a passkey, like any sign-in.
- The same code does not work twice, nor from a second browser, nor after ten minutes, nor after the password was changed. An unknown code and an expired one are answered the same.
- The code is never in anything sent to the server. The account is mailed about the new sign-in.

Status: auto (`enrolment`, `crypto/enrolment`); a third browser let in with a code, and its QR: `check:app`; the QR scanned by a phone camera: hand.

### 1.9 Agreeing, and leaving
- Signing up asks for two separate ticks: consent to the use of health data (with the privacy notice), and acceptance of the terms. Neither is implied by the other and the account is not made on one.
- An account the operator made, or any account after a text changed, sees a screen asking for what is missing before anything else, and can leave from it by deleting the account.
- The privacy notice, the terms and what Spine is for are public pages, linked from every sign-in page.
- The account page lists which features send what to which model provider, or, where the instance has no relay and so no model can be called, says nothing is sent to one (not the provider the device would use by default); it exports everything, and deletes the account after the address is written out (each asks for the password again if it was not typed in the last ten minutes).

Status: auto (`own-account`, `accounts`); screens: hand.

### 1.9a Starting over
- The account page offers Start over: every record, file, share link and the backup's copy of them is erased, and the account stays as it is, with its address, password, vault keys (so the same password and recovery kit), two-factor sign-in, passkeys and plan. The owner is mailed "Your records in Spine were erased", with what to do if it was not them.
- It asks for the address written out (and the password typed again if it was not typed in the last ten minutes) and nothing else: no new password and no new recovery kit, since the vault is emptied, not remade. If the backup's copy cannot be removed, nothing is.
- Every device is signed out, this one too. The next sign-in is with the same password, to an empty archive. A passkey still opens it. Anyone let into the records, or who let this account into theirs, has to be invited again; a printed emergency card stops opening. The owner is told by mail.

Status: auto (`own-account`); screens: hand.

## 2. Getting documents in

### 2.0 Look around before uploading
- On an empty timeline, and in the chat's welcome, Look around the demo first opens the demo in a new tab (`/demo`), which never opens the account's records in it, even with the browser signed in; there Back to your records reloads the account. The demo holds an invented patient's archive of 38 documents about nobody, drawn like a clinic's own (a thyroid followed over a year in three visits, an eye check and blood tests on the same day at the same clinic, a pneumonia from the family doctor to the hospital, a urine infection, a skin visit, an annual check-up). The documents are in Romanian and each is already translated into English, French and German, so a reader in one of those sees the translation with a note that it is one and a way back to the original. The links between documents are confirmed (two are left as suggestions) and eight episodes are named in the interface language, with two left as suggestions to confirm, so Review, Episodes and the connected documents of a document have something to show. One document is left waiting for review. Nothing is read by a model and nothing leaves the host.
- The sample records are never added to an account: in one they would sit among real records, in its shares, exports and answers. An account that took them in before keeps a banner that says they are samples, and Remove the sample records takes away exactly them, not anything uploaded since.

Status: auto (`demo`: the records are written without a model, marked as samples, translated, linked and grouped, and only they are removed; `demo-archive`: every document of the archive, its three translations, its links and its episodes); in a real browser: `check:app` (the demo opens in a tab of its own from a signed-in account, with a way back, and the account's archive stays empty); screens: hand.

### 2.0a Being shown where to start, and asking how Spine works
- The first times the records are opened with nothing uploaded, a note beside Ask offers a welcome (on a phone, a dot on the Ask button); the chat does not open over the page by itself. The welcome says in a sentence what Spine does, with two buttons under it, Add a document and Look around the demo, and four questions about how it works as links (adding, the "check" marks, sharing, privacy). It says that answers come only from the person's own documents and are not medical advice; what a question sends, and where, is folded under it.
- A question about Spine is answered at once in the person's language, from Spine's own help and not by the model, in their Getting started conversation (or the conversation they are in); the answer says where it came from.
- The note shows the first four times and can be put away; after that nothing. Anything done from it, or a first upload, ends it, and a second device does not greet again.
- The empty timeline has a Get started list that ticks itself off from the person's own uploads, reviewed documents and links, not the sample records, and goes when done or hidden. Its first step asks whose documents these are, in place: a name typed there and saved is the profile's, so the top bar, the emergency card and a share link start from it and it is written once. Then add a document, review what was read, and share it; only the step that is next has its link. While an upload waits for its grouping, Review leads to the first such upload on the Upload page, scrolled into view, and otherwise to the review queue.
- Once the first document is in, the list shows its next step only, so the timeline's cards come first; a card wears no "Unreviewed" mark (the menu's Review count and the Review page say what nobody has looked at), only what Spine itself doubts ("values to check"); and what the app has to say after an upload is the assistant's button's count, which opens it, not a second note floating beside it.
- A tip appears the first time an upload waits for its grouping, and the first time documents have been read; Got it puts it away for good, Tell me more opens the answer about it in the chat.
- A tip also appears the first time a document has results (they are on Trends too), names doctors (they are kept on Doctors, and a possible duplicate is asked about, never merged by itself) or has a suggested connection (it stays a suggestion until confirmed); a document page shows one at a time. The results and doctors tips are also on the Trends and Doctors pages, and Got it in either place puts both away.
- Trends, Doctors, Library, Episodes, Review and Search each say in a line under the title what the page is for; the help also answers what results and trends, doctors, connected documents, episodes and the Library are, from a tip's Tell me more or a question to the assistant, though the welcome offers only the first steps.
- Asked in the chat how the app works ("why does it ask for my password again?"), the assistant reads the same help and answers from it. With an empty archive no model is asked: the panel says there is nothing yet, with "Add a document", and offers the help's questions about Spine, whose answers need no model either.
- The app's reports on uploads collect in one Activity conversation, which is unread again with each report; a file attached in a conversation is reported there instead.
- None of it is in the demo or in a share.

Status: auto (`guide`, `chat-notices`, `chat-agent`, `i18n-coverage`, `GuideTip`, `ChatWelcome`); in a real browser: `check:app` (types the name on the first step, sees it in the top bar and on the emergency card, and the next step offered); live (`guide.it.ts`: on an empty archive the assistant explains sharing from the app's own text, says what goes to the relay without claiming it cannot see it, and invents nothing for what Spine does not do); screens: hand.


### 2.1 Upload a PDF that holds several documents
Status: live (`journey.it.ts`: a six-page export of four documents is read by the real text reader and model; titles, dates, providers, results and doctors come out as printed).

The owner drops a 40-page scan on the Upload page. It was a stack of letters, results and a discharge note.

- The upload is accepted at once, and the page shows progress while it is read.
- Once its documents are read (for a file this long, after the owner has checked the grouping, 2.5), the upload's row lists them, each with a title (the one printed on it, else a short generated one), never the file name.
- A page numbered "1 / 1" after one numbered "3 / 3" starts a new document; a page numbered "2 / 3" continues the one before.
- If the model cannot be reached, the upload waits and is tried again by itself; if it fails for another reason, it is marked as failed with that reason (2.7). Either way the original file is kept and nothing is half-written.
- A PDF of more than 500 pages is refused before any page is drawn, and the upload says to split it and add the parts. A page declared to be very large is drawn smaller, to at most 25 million pixels, not refused; the device's memory is not the file's to spend. In a real browser: `check:browser` draws a file that names a page of 5000 by 5000 points, and sees a file of 501 pages refused.
- Every document starts **unreviewed**, and the upload starts with its grouping **unconfirmed** (see 2.5): its documents are listed on the Upload page but are not yet in the timeline, search, shares or trends.

Status: auto (`pipeline`, `continuation`, `upload`, `grouping-confirmation`).

A file can also be attached in the chat instead (12.1), and the app reports there when it is read (12.2).

### 2.2 The same file twice, or a file that is not a document
- A file already uploaded is refused as a duplicate and points at the existing one, unless that upload failed (see 2.7), in which case it is tried again.
- A file over 200 MB is refused with a reason.
- PDFs, photos (JPEG, PNG, and an iPhone's HEIC, which is made a JPEG), Word documents and plain text files of up to 2 MB (both made a PDF) are accepted, judged by the file's contents, not by its name or the type the browser reported. Anything else is refused and named on the page, and nothing of it is kept on disk or recorded. The type recorded is that of the file kept.
- A duplicate leaves no second copy on disk.
- A photo is accepted only where something can read it: the model, where image reading is switched on, or local OCR, for photos that came through Scan (2.8). Otherwise it is refused with the reason, the picker offers no pictures, and nothing is kept.

Status: auto (`upload`, `convert`, `photo-set`).

### 2.2b Add a zip
When a drop or a zip becomes two files or more, one block above the rows says what it comes to while it is read: "20 files · 37 documents · 412 pages · 2 being read · 5 waiting for your grouping check · 1 could not be read", with a bar; every file is in exactly one of read, waiting for the check, being read, failed or already there, so the counts add up (`web/src/batch.ts`).


A zip goes in the same Upload box. What it is, is told by what is inside, not by its name.

- A zip with a Spine `manifest.json` (an export, see 9.5) is **restored**: the files come back with their pages, grouping, hidden pages, details, results, doctors, tags and notes, **without the AI** and without sending anything anywhere. Page images are made again, so a big archive takes a while and each file shows as reading until done.
- Any other zip is a folder of files, its names as they were typed (Romanian letters too, from a zip made on a Mac): each PDF, Word document and text file in it (and each photo, where image reading is switched on) is added as if sent alone and read the usual way, up to 500 files. Hidden files and `__MACOSX` are left out without a word; any other kind of file is skipped and named. A Word document sent on its own is added as one document (converted to a PDF); an Excel or PowerPoint file, which is also a zip, is refused and named.
- Any other zip's files are all kept and saved, encrypted, to the vault first, and only then read. While they are being kept and sent, a bar says "Keep Spine open: your 56 files are being saved, encrypted, to your vault", and the screen is held awake; switching to another app or closing the page then stops it. Once saved it says so, and the page can be closed: the files are read the next time Spine is open, on any of the person's devices, each picked up where it stopped. With Spine open on two devices one reads a waiting upload and the other leaves it ("being read on another device"), so it is read and paid for once.
- The page says what the zip was and how many files were added, restored, already there or skipped, a success too, and keeps saying it (after a reload, and on another device) until the owner ticks "Seen: take this away". Where files or documents were left out or need a look, it opens to the list: each file already in the archive, each skipped with why, each whose restore failed, and each file or document the zip holds twice, which is left out and marked for the owner to check ("Check that nothing is missing"). A zip refused as a whole (not a zip, empty, a damaged or newer export) is kept the same way.
- Duplicates are recognised: a file already held (same checksum) is skipped, and so is a document whose text matches one already held, even if its file was cut differently (a single exported document). If one file holds both documents already there and new ones, the new ones are restored and the others are kept out of sight (their pages hidden) rather than appearing twice.
- A manifest that is damaged, or from a newer version, is refused with that reason; one that does not fit its file leaves nothing behind and the upload shows as failed.
- A file whose restore failed (the plan's pages full, the app closed while it ran, a file that does not fit what the export says) keeps what the export said of it until it is restored. Its row says "Could not be restored" and offers **Restore again**, which restores it from that, without the AI and without the zip, with its notes, tags, links and episode; the report's line for it says so and turns to restored once it is. Adding the same zip again restores it too, into the same upload, instead of calling it already in the archive.

Status: auto (`archive`, `work-claims`; `batch` for the counts of the block, `KeepOpen` for when the bar says the files are saved, `ImportReports` for the report kept until it is ticked; `archive`'s "a restore that fails, run again" and `UploadRow` for Restore again).

### 2.3 A photo of a paper report
The owner photographs a letter and uploads the picture.

- The page says, before the upload, how a photo is read: by an AI model, through a relay that keeps nothing, or on this device where local OCR reads photos (2.8).
- Where local OCR does not read photos, the photo is read by the model directly. Where it does, a photo that came through Scan is read as any scanned page is (2.4).
- A photo taken sideways (the phone's orientation flag) is shown and read upright, and a very large photo is reduced before it is sent. The original is kept as it was. A photo that declares more than 120 million pixels is refused rather than decoded.
- It becomes a one-page upload with the usual title, details and review.
- With neither image reading nor local OCR, the owner is told that photos cannot be read here, and nothing leaves the machine.

Status: auto (`photos`, `upload`, `photo-set`); live (`photo.it.ts`: a page rendered to a picture, with no text layer, is read by the model, its values come out as printed and no box is drawn); the upload and the upright page in the running app: hand.

### 2.4 A scan with no text layer
The file is a PDF made by a scanner or a scanning app, so its pages are pictures with no text.

- With the default settings, the page keeps whatever local reading found and nothing leaves the machine.
- With image reading switched on (two settings, both required), only pages with no text layer that local OCR could not read confidently are sent to the model, one page per call.
- A page that has a text layer is never sent as an image.
- If the model refuses a page or gives no usable answer, the page keeps its local reading. If the model could not be asked at all, the upload waits (2.7).

Status: auto (`parser`, `ocr`, `read-page`).

### 2.5 Fix how the pages were grouped, and confirm it
A document that is being processed has nothing to show, so it is not offered: the Upload page lists an upload's documents only once they are read, and the grouping screen says "Not read yet" until then, the notice after an upload names its documents without a link until then, and a document opened by its address while it is being read says "This document is being read. It opens here as soon as it is ready." and opens itself when it is (`web/src/processing.ts`).

A short file is not asked about: one of fewer than six pages (`SPINE_GROUPING_CHECK_FROM`) is cut by the page-to-page step and each part read as its own document at once, so a three-page file of two documents is in the timeline with no press after choosing it, and "Pages and grouping" regroups it afterwards. Every longer upload cut into several documents asks the owner to check how its pages were grouped; this step is not optional. Each upload's row on the Upload page is named by the file chosen (a scan by its first document), says what it holds ("60 pages, 41 documents, uploaded 24 Nov 2026") and one state in words: "Being prepared…", "Waiting for you to check the grouping" with the filled "Check the grouping", "Being read… 12 of 41", "Waiting" with what it waits for, "Could not be read" with why, or "Read" with "Show the 41 documents"; it has one way to the grouping page, that button while the check waits and the quiet "Pages and grouping" otherwise, and a damaged PDF says "Could not be read: The file is damaged or is not a PDF." The upload shows "Check the grouping" on the Upload page and the Timeline says how many uploads are waiting. Until the owner presses **Grouping is right**, its documents are out of the timeline, search, review queue, shares, trends and related documents, cannot be marked reviewed (the document page says why and links back), and are not looked at for links or embedded. Uploads made before this step existed and restores from an export count as confirmed. Pressing it records the decision at once and starts the reading of the upload's documents in the background: the Upload page does not ask again, the row says "Being read… 7 of 22" (it counts as being read whether a document is being read or waits its turn behind another upload's), and each document appears in the timeline when it has been read, not before. The list itself carries whether a reading runs (`reading_now`), so a page drawn just after the press shows it from the first moment. Documents the reading service could not answer for (the provider busy, a timeout) are read again by themselves, after a minute, then five, fifteen and an hour, and the page says when.

- Where adding pages is limited and the upload is more than is left (what the plan has left and any top-up, and the account's own cap on a shared plan), the grouping check says so in its bar before the owner confirms: "Reading this takes about 40 pages and you can add 12 now. The rest is kept and read when you have more pages.", with the way to more pages, and the button reads "Grouping is right, read what fits". Where nothing is left at all, the upload page says so above the place to drop a file, before one is chosen: "You have no pages left to read. A file you add is kept, and is read when you have pages." Nothing is said where nothing limits adding (`web/src/reading-estimate.ts`).
- Pressing **Grouping is right** puts the documents in the timeline and the review queue and starts looking for their links. Changes made to the grouping before that need nothing else pressed: the documents are read as they are grouped when the button is pressed.
- If the grouping is wrong, the owner fixes it first (below, or, for an export whose pages are mixed, by asking the assistant, 12.4) and then confirms. A confirmed upload stays confirmed even if it is regrouped afterwards.

The owner opens an upload's **Pages and grouping**. Pages 11 and 12 belong with the document before them.

- While the grouping is asked about, the page is headed by the file's name and asks one question: "Spine cut these 60 pages into 41 documents. Look through them, then confirm." with **Grouping is right**. Each document shows its pages and one line ("Document 3 · pages 5–6" until it is read; no guessed title), with **Join with the one above** between two documents, **Split here** (scissors) between two pages, and **Hide document** beside its name. Turning or hiding a page is done in its large preview, which says "tap to zoom" on a touch screen and "click to zoom" otherwise. "Sort automatically" and "Delete this upload" are at the foot. On a phone the pages sit two to a row.
- Once confirmed, the page is headed "Pages and grouping" and only shows the grouping; **Change the grouping** brings the controls back, and none is offered while the documents are being read.
- Pages show as thumbnails grouped by document, each with a small magnifier in its corner; clicking or tapping a page opens a large preview, where the arrows, the keys or a swipe move along the pages, a tap fits or fills the width, and on a touch screen two fingers zoom and one finger then moves the zoomed page (`page-gestures`).
- A split between any two pages of a document, and a join between two neighbouring documents, are each one action.
- Neither reads anything yet. The grouping is saved and the affected documents go back to review. Once the grouping has been confirmed, each is also marked "Changed: read again when you finish" and a bar counts them; when the owner has finished grouping, **Read them again** reads each changed document once, from its pages' text; the pages themselves are not read again. If a document that was reviewed is affected, the screen says so first, because reading it again replaces the details the owner did not edit by hand.
- Afterwards the screen says whether the reading worked. If it fails for a document, the grouping stands and **Read them again** tries that one again.
- Values, doctors and fields move with the pages they were read from.
- Any page can be **dragged** to another place (held near the top or the bottom of the screen, the page scrolls, so a document that is not in view can be reached; dropped on a page of its own document it takes that page's place, on one of another document it goes before or after it by the side, and anywhere else on another document's card it goes to its end): before another page of its document (to reorder), into another document, or into the strip between documents to become a document of its own. The page keeps what was read from it (its fields and results go with it), pages are numbered again in their new order, and the documents it leaves and joins go back to review and wait to be read again. A page that was moved shows a small asterisk, and hovering says where it is in the file. A document left with no pages is folded into where its last page went.
- **Hide this page** in a page's preview sets that page aside, and **Hide document** beside its name sets a whole document aside, however many pages it has. A hidden page is kept (with its image and text) but is left out of the document's view, search and the next reading, and, until the document has been read again without it, the document is left out of the links that share it, because its summary may still say what the page said. A document with every page hidden is left out of the timeline, search, review, share links, a doctor's list and the trends; on this screen it is dimmed with a banner and a **Show all pages** button, and the upload's card on the Upload page counts it ("1 hidden") so it can be opened and brought back.
- **Read them again** skips a document with every page hidden, since there is nothing to read; it does not call that a failure.

While the grouping waits, where the plan has the assistant, a note beside the chat's button offers help, on a phone too: "Not sure what you are looking at? Ask the assistant". It is shown once for an upload on a device and put away by its ×; the chat is not opened by itself, since it would cover the page it is about. Pressed, it opens a new conversation about this upload with three questions to press: "What am I looking at?", "Which documents should I look at first?" and "Is anything mixed up?". The assistant reads the upload (`get_upload`), which tells it the places the page-to-page step was least sure of, so it names pages rather than all the documents, and it answers in the question's language and changes nothing.

Status: auto (`regroup`, `structured`, `move-page`, `page-hiding`, `grouping-confirmation`, `upload-reading-state`; `pipeline` for which uploads ask; `processing` for when a document can be opened; `UploadRow` for the row's name, state and one way to the grouping page; `UploadPages` for when the controls are offered; `reading-estimate` for the pages a reading takes; `page-gestures` for the swipe and the zoom; `chat-notices` and `help-offer` for the offer and what the assistant is told); live (`grouping-help.it.ts`); screens: hand.

### 2.6 A very long document
A 300-page discharge file that is one document.

- It is one document on every screen, however long: nothing asks its owner to split it, and nothing says it is too long.
- A short document goes to the model in one request. A long one is read in parts of whole pages, each under its real page number, small enough that the model reads all of a part and its answer fits (about 8,000 characters of text a part with the default settings, some three pages); no page is lost or repeated and nothing is shortened to save money. A page that prints many of the tests the reading named and came back with few results is asked about once more, alone, without anyone being told. A single page that alone exceeds the model's window (`SPINE_LLM_CONTEXT_CHARS`, 300,000 characters by default) is cut, and nothing else is.
- A part whose answer still does not fit is read as two halves, and those the same way, down to a single page.
- The title, date, provider and type come from the first part; the tags, doctors and follow-ups from all parts, each once; every part's results and fields are kept, and two tables from two parts stay two tables.
- The summary is of the whole document: one more short request writes it from the parts' summaries. If that request fails, the document is read all the same with the first part's summary.
- The parts are read side by side with the upload's other documents, never more requests at once than `SPINE_LLM_CONCURRENCY`.
- If any part cannot be read the whole document counts as not read, so it never looks complete when it is not; asked about again, only the parts that failed are read.
- A field lands on the page the model named, also for a document that starts after page 1, and on the nearest page when the model names one the document does not have.
- Documents are read several at a time (`SPINE_LLM_CONCURRENCY`, 4 by default), and one failing does not hide the others.

Status: auto (`reading-limits`, `reading-completeness`, `answer-room`, `concurrency`); with the real model: `long-document.it.ts`.

### 2.6a A document that could not be read
One letter of a scanned pile gets no usable answer from the model: the answer never ends, or cannot be kept, or the model declines the text.

- The other documents of the upload are read and shown as usual; the one that failed is asked about once more after them, by itself. A long answer is not such a failure: it is given all the room there is at once, and the document is read in smaller parts if that is not enough (2.6).
- If that fails too, the document is kept with its pages and says **Could not be read**: on the upload's row, on its grouping page and on its own page, each with one sentence of why (the AI model declined the text; or the reading gave no answer that could be kept) and a **Read again** button. No sentence is about the document's length.
- The grouping page's sentence after the reading says so too: the documents that were read are in the timeline and waiting in Review, and those that could not be read say so below (or that none could be read).
- It is not in the timeline, the review queue, search or a share, and no empty "Document" stands in for it. The report in the conversation counts it apart from the documents that were read.
- A document that was read before, whose pages changed and whose new reading failed, keeps its earlier details and its place, and its page says they are from before, with the same reason and button.
- The upload is done. It does not ask for its grouping again, and nothing reads the document again by itself: not reopening the app, not the next day.
- **Read again** reads the upload's unread documents in the background; the row says they are being read, and each appears when it is read or says again that it could not be.
- Changing the document's pages (a split, a move) and pressing **Read them again**, or confirming the grouping again, reads it as any changed document.
- A document that could not be read because the service was busy, down or over its allowance is not this: it waits and is read by itself later (2.7).
- The assistant, asked about such a document, says it could not be read and where to read it again, and proposes no change to it.

Status: auto (`unread-documents`, `reading-limits`, `answer-room`, `relay-measured`, `chat-actions`, `processing`, `Upload`); the Read again button on the three screens in the running app: hand.

### 2.7 The model is unavailable
The provider is down, or its answer is unusable, while a file is being read.

- Where the provider is down, cannot be reached or is over its allowance, the upload is not failed: it waits, the page says so, and it is tried again by itself while Spine is open (after 1, 5 and 15 minutes and then every hour; the next day where a day's allowance is used up).
- Where waiting would not help (the provider turned the request down, or the model's answer for a photographed page cannot be used), the upload is marked failed, with the reason, and the page shows it.
- Nothing half-written is left: no documents with missing details, and no old documents removed when a file was being read again.
- The original file is kept.
- A failed read of one document's details (as opposed to the whole upload) leaves that document unread, saying it could not be read (2.6a); the upload's other documents are shown.
- The failed row offers **Try again**. It runs the upload again the way it was first read (the configured parser, not the model for every page, so nothing is sent off the machine that would not have been the first time), and replaces what the failed attempt left only once the new reading has succeeded, so a second failure changes nothing.
- Uploading the same file again does the same, instead of being refused as a duplicate of the failed one. A file whose earlier upload is done, or still running, is a duplicate as before.
- Closing or reloading the page while an upload is being read does not fail it: when the core starts again the upload is read again from its file (a restore, and an upload whose file never reached the vault, is marked failed with "interrupted"; so is one whose file has stopped the app twice on that device, which can then be deleted or tried again).
- Try again is for an upload that failed: for any other it is refused, and for another user's it is reported as not found.

Status: auto (`pipeline`, `model-wait`, `upload`, `resume-stalled`); the Try again button, closing the page while an upload is read and opening it again, and a failure, then a recovered provider, then a retry in the running app: hand.

---

### 2.8 Scan paper with the camera
- There is one way in: the Upload area (or the chat's paperclip). A picture chosen, dropped or taken with the phone's own camera from the picker goes to Scan by itself, and everything else is uploaded as it is (`web/src/scan/route.ts`). An iPhone's HEIC photo goes to Scan where the browser can draw it (Safari) and is uploaded as it is where it cannot (Chrome); Spine then makes it a JPEG on the device. Other picture types the browser draws, such as WebP, go to Scan too.
- A photo has the corners of its page shown to check, or to place where no page was found, and is cleaned up. A PNG or a GIF (a screenshot, an image a clinic sent) becomes the page as it is, whole, with no corners asked for and no clean-up.
- Pictures are offered wherever something can read them: local OCR on the device (then the Upload page says that the words read there are sent to the model, as any document's are, and whether an image may go too) or the model where image reading is allowed.
- The four corners can be moved by hand; the page is then straightened and, unless turned off for that page, cleaned up (shadows and fading flattened, handwriting kept). All of it happens on the device.
- Everything is on the one screen: the pages stay in view as they are added, and each can be moved, have its corners redone (a sheet over the same screen), be filtered or be removed in place; "Add a page" is at the end of them, and the set is saved as one document, which the grouping screen can split afterwards. The photos as taken are kept beside it.
- Photos chosen on the Upload page, or attached in the chat, go to Scan first (one photo: its corners are shown; several: each is added with the page found in it). A photo attached in the chat comes back to that conversation after Save, and the report of reading it is written there (`POST /api/chat/attachments?photos=1`).
- Where neither image reading nor local OCR is switched on, Scan says so instead of filling the archive with pages nobody can search.
- A single photographed letter needs no step after the scan: it is read as one document, which needs no grouping check, the Upload page it is sent to follows it and opens the document once it is read (`web/src/scan/open-when-read.ts`), and the document page translates it at once into the language of the screens, with the original one tap away ("Show original"). Several documents, or one that waits for the reading service, stay on the Upload page.

Status: auto (`scan`, web algorithms; `photo-set`; `web/src/scan/route.test.ts`: which files go to Scan, and a screenshot kept as it is; `open-when-read` for opening a letter once it is read); screens and the camera itself: hand.

## 3. Checking what was read

### 3.1 Review a document
A document's title is the one printed on it, and where that only names a kind of document and would be the same on many ("Raport medical") the reading adds what tells this one apart after a colon ("Raport medical: endocrinologie, TSH și FT4"), never the date, the clinic or the patient. Titles of documents read before that are changed by "Read again". On a document's page "Connected documents" is what the owner confirmed, each link said with both documents' dates; what is only suggested is one separate list below it, "Suggested connections (7)", each suggestion said once as "first → second" with the other document's date, the open document named "this document", what they share, and Confirm or Not related, five shown and the rest behind "Show all".

The owner opens a document from the Timeline or the review queue. Reading mode shows the details, doctors, measurements and fields beside the scan. **Review** makes the same page editable; **Done** saves and marks it reviewed.

- Every part is editable: title, date, type, provider, tags, summary, notes, doctors, measurements (name, value, unit, range, date) and each extracted field. When the document is written in a language other than the one the screens are in, a note above the form says so: "You are correcting the original, in Română. The English version is a translation and is made again after you save."
- Clicking a field or measurement shows its page and, where there is an exact box, the box it was read from. It stays until another is clicked, the same one is clicked again, or Escape is pressed; nothing follows the mouse.
- Done saves everything in one step. If anything is invalid, nothing is saved and the problem is shown.
- A measurement's flag (low, high, normal) is worked out again from its value and range on save.
- Fields that belong together, such as one medicine's drug, dose and frequency, show together.
- The review queue is grouped by the file each document came from, newest first, each headed by the file's name and "12 of 41 reviewed" (only the newest open when there are more than three). A row starts with its date, never cut, then the kind and the clinic; the title is a second line only when it says more than the kind, and a title printed in capitals is shown in sentence case. The whole row opens the document.
- A document opened from the review queue starts in edit mode; from the Timeline, in reading mode.
- A document that has been regrouped or read again shows up as unreviewed; saving an edit with Done marks it reviewed.
- **What the owner sets stays set.** Reading a document again fills in what the owner has not touched. A title, date, provider, type or summary the owner changed keeps their value (clearing it hands it back to the reading). A field or a result the owner added or changed stays, and the new reading does not repeat it: it holds its place, the same label in the same group, or the same test on the same day. A field or result the owner removed is not brought back, unless a later reading says something different. The tags the owner changed on a document stay too; taking every tag off hands them back to the reading. Doctors are kept if the owner changed the list; otherwise a new reading replaces them, except those read from a stamp or a signature (5.1). The owner's notes are kept, and are given to the model when it reads again, as context only.

- On a phone the page has two views of the document, "What was read" and "The paper" (in the order they stand side by side on a wide screen), switched under its name and kept there while scrolling; it opens on the paper (with the name and the date above it), and on what was read when the person came to check (from the Review queue, or a link to a part of it). A value pressed there shows under it the band of the page it was read from, the value marked ("As it is on the paper:"), or "See the page" where the reading found no place for it. From the medium width up the two stand side by side as before.
Status: auto (`document-edit`, `structured`, `owner-edits`, `review-queue`); screens: hand.

### 3.2 A page the machine could not read
The owner opens a document, sees an empty text view for page 3, and asks for that page to be read with AI.

- The button is offered per page, never per document, and only when image reading is switched on.
- Only the pages chosen leave the machine, and the owner is told that before it happens.
- The page's text replaces the empty one only if the new reading succeeds, and the document's details are then extracted again.
- A page marked as read by a model says so, and nothing is highlighted on it; a field read from it shows the page it came from.

Status: auto (`ai-reading`, `read-page`).

### 3.3 The details look wrong, but the text is right
Above the scan, a small label says how the page was read ("Extraction: Text layer", OCR, AI or Not read). Beside the Review button, a **Read again** menu has the two ways to read again, kept apart: **Read page with AI** (this page's image goes to a model, then the document's details are extracted again) and **Read whole document** (the document's pages are read again the way an upload reads them here, on this device, grouping kept, then its details are extracted again). Choosing one says in a line what it replaces and what it keeps ("Reads it again and replaces what you haven’t edited. Your edits and notes stay, and it goes back to Review."), not where the pages go, which the account's list of what is sent says once for every reading; nothing runs until it is confirmed. There is no choice of model: the model is the operator's (the AI page of the admin).

- It replaces fields, measurements and doctors only if the new answer is valid; otherwise the old ones stay.
- The document goes back to unreviewed.

Status: auto (`ai-reading`).

### 3.4 A clinic's report, read as it is written
A clinic's "raport medical" or lab bulletin, whose sections are free text.

- A consultation gets what such a report holds: report number, each service performed with its result, history split into family, personal, habits and current treatment, symptoms and examination, the diagnosis with its ICD code (and what the report left uncoded), and the recommendations split into tests, lifestyle advice and medication.
- A lab bulletin is dated by when the sample was collected, not issued, and its values by that date.
- Lab values quoted in a consultation's text become measurements, each with the date it was taken, often earlier than the visit; BMI is among the vitals.
- A prescription's medicines show as one group each (drug, dose, frequency, duration).
- The patient's national ID, patient code, phone number and age are never extracted.
- A page footer "1 / 1" after "3 / 3" starts a new document, so two bulletins in one PDF split.
- A document that could not be read still exists and says so, on its upload's row, on the grouping page and on its own page (2.6a); it is in Review only once it has been read.

Status: auto (`structured`, `continuation`).

### 3.5 The review queue
Over the list, "Check the 41 values read with low confidence" opens `/review/fields`: the values the model was unsure of (handwriting, a faded line) from every document not yet reviewed, one at a time, each with the page it was read from and the place marked, the value as read, and Keep (it is right) or Save the correction, and Skip. Either makes the value the owner's, so it is not flagged again; "3 of 41 checked" says where they are, a value appears once, and the page ends with "All checked" (`web/src/fields-to-check.ts`). Results (measurements) are checked on their document's page.

The owner works through what has not been reviewed.

- The queue lists every unreviewed document, file by file (five of each, the rest behind "Show the other 12"), each drawn as a loose vertebra (not yet on the spine), and says how many are waiting; with none it says so.
- A document opens in edit mode from the queue, in reading mode from the timeline.
- Done saves it and marks it reviewed, and it leaves the queue and joins the timeline's spine as a solid vertebra.
- A document that was edited by a re-read, a split or a join returns to the queue.

Status: auto (`documents`, `document-edit`, `regroup`, `review-queue`; `fields-to-check` and `to-check` for the values read with low confidence); screens: hand.

---

## 4. Following my health over time

### 4.1 Watch one test
The owner opens **Trends**, picks "Hemoglobin", and sees a chart.

- Every test with a value is listed with its latest value and a low/high mark. The main list is the tests with two numeric values or more, which are the trends; a test with one value, or with values that are not numbers, is under "Single results", and the words of an antibiogram (sensitive, intermediate, resistant) under "Susceptibility tests". A word a lab printed (`Sensibil`, `Rezistent`, `Pozitiv`) is shown in the reader's language, by a fixed map and not a model (`core/src/qualitative.ts`), and the Romanian words inside a unit are too (`UFC/mL` is `CFU/mL`, `/câmp` is `per field`); dates follow the language.
- The chart is a line through the values in date order, the newest reference range as a band, each point coloured low/high/in range and linking to its document. A table of the same values sits beside it.
- A value in a different unit, a value that is not a number (`<0.5`, `pozitiv`), a value with no date, and a repeat of a value already drawn are listed in the table but not drawn, and the page says so.
- A unit written two ways (`mUI/mL`, `mIU/mL`; `µg`, `ug`) counts as one unit.
- A value known only to the month ("03.2026") is drawn at that month and marked "month only".
- Lab results are dated by when the sample was collected, not issued.
- A value with no date of its own has its document's. When the owner corrects the document's date, those values follow, here and on the document, and stay corrected when the document is read again; a value printed with its own date keeps it.
- Values quoted inside a consultation ("TSH 3.10 on 03.2026") join the same trend, with their own date.

Status: auto (`trends-doctors`, `structured`; `owner-edits` for a corrected date; `trend-words` for the three lists and the words in the reader's language, `qualitative` for the map behind them); chart look and phone layout: hand.

### 4.2 Two labs call a test different things
One laboratory prints "TSH", another lab "Hormon tireostimulant". The owner opens one and chooses "same test as" the other.

- The values move to the chosen test, and the old name stops being listed.
- A document read later that uses the old name is filed under the chosen one.
- A new reading is told the names already in the archive and asked to reuse one when it is the same test.
- Nothing is merged without the owner choosing it, except one thing: after an upload is read, two rows shown under the same name and unit that never share a paper are joined by themselves (one test named two ways by the reading, as "thyrotropin" and "thyroid stimulating hormone" both shown "Tirotropină (TSH)"), and the upload's notice says so; systolic and diastolic, both "TA" in mmHg on every sheet, are never joined. A merge cannot touch another user's tests.
- Two names of one common test (TSH and thyrotropin, free T4 and free thyroxine, the names a blood count and a lipid sheet use) are asked about in the upload's notice, never joined by themselves; glucose in urine is not glucose in blood, and neutrophils as a percentage are not a count.
- A merge can be taken back: the test's page lists what was joined into it under "Shown together", each with "Separate", which files its values under its own name again and stops filing later documents there; a pair separated is never joined or asked about again.
- The list is in the order of the names shown, in the screen's language, and a test is named by the name most of its values carry; two rows next to each other with one shown name get "The same test? Show as one" between them.
- A graph's axis does not go below zero for values that cannot, and its dates are written as the screen writes dates.
- A test can also be renamed everywhere (typing the name of another test merges them) or have its values deleted, from the Library (6.4).

Status: auto (`test-names`); screens: hand.

### 4.2b A test not worth following
Consultations note a temperature, read as a test like any other, and its line over time says nothing. The owner opens it and presses "Hide from Trends".

- It leaves the list of trends, and what later documents add to it is hidden too. "Hidden tests" at the end of the list, folded, names those hidden, each with "Show".
- Its values stay on their documents. A share link's Trends leaves the test out, and the documents it shares still show the value; the assistant still answers when asked about it, and does not suggest it.
- A renamed test stays hidden, and so does one whose values are deleted in the Library, for what a later document brings. One joined by hand into another is hidden or shown as that one is; one joined by itself after an upload stays hidden.
- An export of everything carries what is hidden, and a restore hides it again, except a test the person already has on their list.
- Someone who only reads the records sees what is hidden and cannot change it.

Status: auto (`hidden-tests`, `slice`, `archive`, `trend-list`).

### 4.3 Something is out of range
- A value outside its printed range shows as high or low everywhere it appears (the document, the list, the chart).
- The range used is the one printed for the patient, not the other groups listed beside it.
- A value with a printed flag but no range keeps the printed flag.

Status: auto (`structured`).

---

### 4.x Group documents into episodes
- Open Episodes. Spine suggests groups of documents that may belong together, from the links between them: a visit, what it asked for, what answered it and the visit that read the answers, never more than a few months and never joined only by being from the same clinic or the same day. Only where Spine does not look for links (`SPINE_LINKING=off`) are two documents of one provider, dated within two weeks, joined as a first guess. A chronic condition followed over a year is several episodes. A suggestion has no title of its own; it is named from its documents, as any episode the owner has not titled (6.2).
- Search again looks at every document for links once more (it uses AI where linking is on) and then groups them. It replaces the app's own suggestions that no longer hold and never touches what was confirmed or dismissed.
- Confirm a suggestion, or say it is not an episode (it is not suggested again). Rename a confirmed episode, take a document out, add one, or remove the episode. Or make one by hand: tick the documents.
- A document is in one episode at a time: putting it in another takes it out of the first.
- The timeline can be narrowed to one episode, and each document says which episode it is in. Facility and a doctor's specialty ("Doctors: any": every document a doctor of that specialty is named on, whatever its type) narrow the timeline and the search the same way; the specialties under the Consultations button narrow to the consultations alone. A type that divides (an investigation into what it is, a consultation into specialties) has an arrow on its button and opens the list of what it divides into, each line with a box to tick and "All" first (a consultation no specialty was read from is under "No specialty", so the lines add up to the type; a specialty is named without the grade before it, so "medic primar M.G." is general medicine and not a specialty of its own), and the button then says which ("Consultations: Cardiology"; of several, the first and how many more, "Cardiology +1"). Any number of types can be chosen, each whole or by what is ticked within it (the urology consultations with the ECGs and the lab results); a type that does not divide is chosen when pressed and no longer when pressed again, and "All" at the start of the row takes every choice back. The years are one button ("All years") that opens a list of which one is chosen.
- A share link can name episodes; it then shares what they hold, and the copy follows the episodes as the owner's device refreshes it (7.5).
- Episodes travel in the whole export and come back with a restore.

Status: auto (`episodes`, `episode-cluster`, `episode-name`, `linking`, `archive`).

## 5. People

### 5.1 The doctors list grows by itself
Each reading adds the doctors a document names, with a role: wrote it, prescribed, referred, mentioned.

- "Dr. Popescu Ion", "POPESCU ION" and "Ion Popescu" are one entry; so are "Ioana-Maria" and "Ioana Maria".
- Two doctors with the same professional code are one entry whatever the spelling; a code is filled in once and never replaced.
- The same doctor on a hundred documents is one entry with a count and a last-seen date.
- The patient is never listed as a doctor, and the national ID, patient code and phone are never extracted.
- A role printed with no name ("Trimis de: medic de familie", "medic curant") adds no doctor, and "medic" alone is not a specialty: a doctor's specialty is the one the paper prints. It is kept as the paper or the stamp prints it. What a consultation is filed under is apart from that: its own "Specialty" field, which the reading gives as one of the sixty specialties Spine knows by name (Romania's list, with general medicine beside family medicine, and dentistry), whatever the paper's language and however it writes it: "medic specialist cardiolog", "Cardiologie" and "Kardiologe" are Cardiology, "ORL" and "HNO" one specialty, "M.G." general medicine and "medic de familie" family medicine. A list narrowed by specialty goes by that field and has one line for each, named by the interface's own word for it in the screen's language (Italian and Spanish too on a shared link) with no translation made for it; the document's page shows the field the same way, and correcting it there moves the document. A consultation with no such field (one read before the list, or whose specialty is only on the stamp) is filed by its doctor's wording where that is one the list knows, and otherwise under the words themselves; a specialty on no list is kept as printed. An entry that is not a doctor is removed on its page with "Not a doctor", which takes it off its documents and leaves their other doctors.
- A medicine's strength, a dose or a price on a receipt or a prescription ("Levotiroxină 50 µg", "2000 UI", "42,50 lei") is never a result, and a date the paper does not print (an admission date on a letter that gives only the discharge) is left empty.
- With image reading on, the doctor on a signature stamp (a small picture on the document's last page) is added too, with their specialty and professional code, as the document's author. Only the stamp is sent, never the page; logos, QR codes and seals are not sent.
- A code is stored only if every character was legible; otherwise the doctor is added without one.
- Reading the document's text again keeps the doctors read from a stamp.
- With image reading off, a photo, or a stamp that is not an embedded picture, no doctor is added from a stamp and nothing is sent; the owner can enter them by hand.
- A PDF that is **digitally signed** adds its signer as an author of each document in the file, read locally from the certificate (a given name and surname, signature valid), so this needs no image reading and sends nothing. A company seal, an invalid signature and the certificate's serial number (an identifier of the person, not a professional code) are ignored. Like a stamp, it stays when the text is read again.

Status: auto (`structured`, `stamps`, `stamps-flow`); live (`reading-says-only.it.ts`); which pictures are chosen, checked on four real reports by hand.

### 5.1b A signature that chains to an authority the operator named
The operator names the authorities they trust for digital signatures (`SPINE_TRUST_ANCHORS_DIR`: for Romania, the qualified providers on the EU trusted list). When a signed PDF's certificates lead to one of them, every certificate was in date at the signing time, each is signed by the next, each issuer is a CA and nothing was added to the file after it was signed, the doctor is filed as `verified_signature` and the document page says "Digital signature verified".

- A signature whose chain ends at a different root, whose certificate had expired when it was signed, or with no authority named, is a label from the file and is not marked verified.
- Nothing ships by default: without anchors no signature is "verified". There is no revocation lookup, and the signing time is the one the file states (SECURITY.md S-23; CR-SIG-01).

Status: auto (`signatures-cms`, `trust-anchors`; the invented chains in `fixtures/make-chain-fixtures.sh`); in a browser: `check:browser` (step `signature-chain`) and `check:app`.

### 5.2 Correct the directory
The owner finds two entries for one person ("Popescu I." and "Popescu Ion").

- An entry can be renamed, given a specialty, clinic and professional code, and merged into another.
- A merge keeps every document and role and removes the other entry.
- The Doctors page lists entries that are **probably the same person**, for the owner to confirm: one name is the other with more words ("Ioana Dumitrescu" and "Dumitrescu Ioana Maria"), or an initial stands for a name ("Popescu I." and "Popescu Ion"). Never two entries with different specialties, never a single word, and never merged without the owner choosing to.
- "Merge into <fuller name>" merges them; "Not the same" hides that pair on this browser.
- A code that already belongs to another doctor is refused and says to merge; a name another entry already has is not merged silently either: the renamed entry stays a second person of that name (`ion popescu#2`, SECURITY.md **M-30**), and merging is the owner's choice.
- An entry that no document names can be deleted; one that is named cannot.
- A signing doctor's name and code can be entered by hand where no stamp was read.

Status: auto (`trends-doctors`, `structured`); screens: hand.

### 5.2b Before a visit
A doctor's page shows, under the details, "From others since your last visit here": the documents of others dated after the newest one that names this doctor (the last visit), newest first, up to ten, each opening its document; when there are more, a line says how many are shown of how many, and that Share these takes all of them. Nothing is left out by its type: what a doctor needs is for the owner to choose, not for the app to infer. "Share these" opens the share form with exactly that list chosen (`web/src/since-last-visit.ts`); nothing is made until the owner creates the link. A doctor with no dated document, or with nothing newer from others, shows no such block.

Status: auto (`since-last-visit`).

### 5.3 A doctor's professional code
The code printed beside a signature ("Cod parafa X12345") identifies a person better than a name does.

- A code is stored as letters and digits only, upper case, and the label is dropped; something too short to identify anyone (under 4 characters) is not a code.
- A doctor read with a code already held by another entry is that doctor, whatever the name looked like; a code only fills a blank and never replaces one.
- Two doctors cannot hold the same code; typing one that is taken is refused and says to merge.
- A merge hands the code to the entry that stays if it has none.
- The code is editable on the doctor's page, and cleared by emptying the box.

Status: auto (`structured`, `trends-doctors`); screens: hand.

### 5.4 Which investigations have I had
An ultrasound or an MRI is stored as text on the document that holds it.

- The result appears on that document, and a search for words in it finds the document.
- There is **no** list of investigations over time, and nothing links one ultrasound to the next.

Status: not built beyond the text.

---

## 6. Finding things

### 6.1 Search
The owner searches for "lombar", or filters by date, tag or type (the timeline also filters by facility, specialty and episode, and has the same buttons for a type and what it divides into as a shared link).

- A keyword search matches a document's title, type, provider, summary and notes, the text of its pages, its extracted values, its measurements' names and its doctors' names.
- A word matches by its start ("lombar" finds "lombară"), accents and case are ignored, and every word typed must match.
- Punctuation, quotes and words like OR in the box never cause an error.
- Best matches come first, a hit in the title above one deep in a page.
- Each result shows a short excerpt around the match with the matched words highlighted, so a document found through its page text, a value or a doctor says why it matched.
- The results stay right after the document changes: an edited value, a page read again, a renamed doctor, a split or a join.
- Filters combine with the keyword and with each other.
- Results show only the owner's documents.
- Search results show a loose vertebra per result and no spine axis, since they are not yet part of the timeline.
- The filters are behind one "Filter" button (with the count of those set), so the answers come right under the box; above them "17 documents · closest first" with "Newest first" to change it; a result shows the line with the word from at most four words before it, and its summary only where there is no such line. Nothing found says "No document has “zzqqx”."
- A search finds a document by the words of a translation kept of it too (its title, summary, notes, values and test names), so a person whose papers are in Romanian and whose screens are in English finds a lipid profile by "cholesterol"; the excerpt shows the translation's words. The paper's own words keep working ("colesterol").
- When nothing has the words, the long words are tried by their start ("pneumonie" finds "pneumonic"), and the page says so: "Nothing has “pneumonie”. Showing words that begin like it."
- Where embeddings are on and the words still find nothing, the page shows what is about something close by itself, under "No document has these words. These are about something close:", each marked "close in meaning". A word that means nothing ("zzqqx") finds nothing.

Status: auto (`search`, `documents`; `similarity` for what is close in meaning; `search-ending` and `search-empty` for a search that finds nothing); screens: hand.

### 6.2 Browse the timeline
The owner opens the Timeline to see their history.

- Documents are grouped by year, newest first, with those without a date under "Unknown date".
- Each year is a spine: a reviewed document is a solid vertebra, an unreviewed one an amber outline.
- A tile shows the type, the whole title (it wraps, and is never the file name), the provider, up to five lines of the summary, the date and its pages, and opens the document in reading mode.
- The list can be narrowed by type and by reviewed or not. The whole archive is held: the page fetches it in batches of 200, though the API itself returns at most 500 at a time. Only the first 40 tiles are drawn, and 40 more each time the end of them comes into view (or "Show more" is pressed), so a long archive does not make a long page to build at once.
- In a language other than the one a document is written in, a tile shows the title and the summary translated, where each is kept and has not changed since; the same goes for the Episodes page and the search results, and the titles on the review queue, a doctor's page, the share pages, the reminders and a document's connected documents. A doctor's specialty (the doctors pages and the specialty filter) and a test's name (the trends) show in the one wording kept for that text (translated in the background, in a single short call, and shown in the original until it is ready), the same for every doctor and document that has it. Nothing is waited for: a title not yet translated shows in the original and is translated in the background (the chat's sources do the same), and the tile switches when it is ready. The titles are asked for only for the tiles drawn.

- A paper whose reading gives only its form's printed heading ("BULETIN DE ANALIZE MEDICALE", "Scrisoare medicală") is titled with what tells it apart, from what was read and with no model: a lab report's first tests, else its diagnosis ("Buletin de analize medicale: TSH, FT4, anti-TPO"). A title printed in capitals is shown in sentence case on cards and in search; the document's page shows it as printed.
- An episode with no title of the owner's is named by what its documents' titles say it was about, and its dates ("Colică renală stângă · 10 – 21 Jan 2022"); where no title says, by the kinds of document it holds, its place (a stay's, where it holds one) and its dates ("Consultation, discharge note and lab result · Spitalul Municipal · 10 – 21 Jan 2022"); the owner can write a title over it on the Episodes page.
Status: auto (`documents`, `document-paging`; `translation`: the title route; `episode-name`); the look, the phone layout and the drawing as the page is read down: hand.

### 6.3 Tags
- Every account starts with its own set of tags (allergy, chronic, vaccine and so on), and a tag is private to its account.
- Those starting tags are the app's own words, so every screen shows them in its language: `follow-up-needed` reads "Follow-up needed", "Necesită control", "Suivi nécessaire" or "Nachkontrolle nötig", on the document, in the Library, in the search filter, in a share link's choice and on the page a doctor opens. A tag the owner typed or the model added is shown as written. One tag is kept under one name whatever the language: the lists offer the shown name and filter, share and save by the kept one, and a starting tag typed as it is shown is that tag, not a second one.
- A tag is kept in one form however it arrives (trimmed, lower case), so "Cardiology" typed by hand and "cardiology" suggested by the model are one tag.
- Tags are edited on the document page in Review, chosen from the account's tags or added as new ones, and the extraction suggests them, preferring the account's existing tags and adding a new one only when none fits.
- Search can be narrowed to one tag, and a share link can be scoped to one, picked from a dropdown.
- The Library (6.4) lists each tag with how many documents carry it, and renames, merges and removes them.

Status: auto (`tags`, `management`, `isolation`, `share`; `screen-words` for the starting tags in the screen's language).

### 6.4 Tidy what the AI extracted
The model names things as it reads them, so one clinic, one tag or one test can arrive spelled several ways. The Library has a tab each for tags, providers (the clinic and laboratory on a document) and tests, beside the doctors list.

- Each entry shows how many documents or values it holds, and can be renamed. Giving it the name another entry already has merges the two; nothing is merged unless the owner types that name.
- Removing a tag takes it off every document and out of the list; removing a provider clears it on those documents; deleting a test deletes its values. The documents stay, and each says what it will do before it happens.
- A share link that uses a tag follows a rename or a merge. After the tag is removed the link shares nothing rather than something wider.
- Renaming a test files later documents that use the old name under the new one.
- Another account's entries are never listed, changed or reachable by id (404).

Status: auto (`management`, `isolation`).

### 6.5 See what belongs with this document
On a document page, Similar documents lists other documents in the archive that go with it, each with why.

- The same test: a TSH from another lab, whatever it calls the test. The same doctor. Why is written under each.
- Tags or a provider alone do not make two documents related.
- Where embeddings are on, documents that read alike are added (a consultation about the same condition, a report in the other language), and the list fills in a moment after a new document is added.
- Documents the owner set aside are never listed, and another account's never are.

Status: auto (`similarity`).

### 6.6 Find a document by what it means
Where embeddings are on, Search offers "also find documents that mean the same". Typing "low iron" can find a report that says "deficit de fier"; the words still work for exact things like a code or a value.

- Results from words and meaning are merged; a document both find comes first.
- The filters are for the word search and are hidden while this is on.
- With embeddings off, the option is not shown and nothing is sent anywhere.

Status: auto (`similarity`).

### 6.7 See the chain of care around a document
On a document page, Connected documents (the care chain) shows the consultations and tests around it as a timeline by date, the document itself marked. Under each document it says how it connects to an earlier one: "requested by", "follow-up of", "same episode as".

- When the owner confirms an upload's grouping, and after a document is read again, the app looks for links in the background. Nothing is searched before the grouping is confirmed, so links are never judged against a grouping that may still change. A consultation that recommended tests and the laboratory report that followed come up as suggestions, marked "suggested", with Confirm and Not related.
- The app only suggests when the data points to a candidate (the same test or doctor, a laboratory or imaging document within 90 days after a consultation); a conservative model then decides. A request never points backwards in time.
- Not related removes the suggestion for good: that pair is not suggested again. Confirm keeps it; Remove on a confirmed link takes it away.
- Look for links again asks for a new search of this document; it replaces only the waiting suggestions for the pairs it looks at again, never what was confirmed, added or dismissed, and never a suggestion about a pair it did not look at.
- The notes the owner wrote on a document are shown to the model with it, as context, and are also given to the model when the document is read again (they are never a source of values and are kept through a re-reading).
- Add a link lets the owner connect two documents by hand with one of five relations and a search for the other document. It works even when the server has linking switched off (`SPINE_LINKING=off`), in which case the card says so and offers no search.
- A document the owner set aside, or another account's, is never in a chain, and deleting a document removes its links.

Status: auto (`linking`, `llm-link-labels`, `chat-agent`: the chain reaches only shown documents); live (`model-seams.it.ts`: a consultation that recommended a blood count and a lipid profile is linked to the report that answers it, in the right direction, as a proposal).

### 6.8 Ask a question of my records
A round **Ask** button sits in the corner of every page. It opens a panel beside the page (there is no entry for it in the menu); the owner types a question in plain words and gets an answer built only from their own documents, and the conversation follows them from page to page.

- The panel says what page the owner is on. On a document page, "what does this mean?" or "is this value normal?" is about the document on screen, and about the field or result they have selected. On the Timeline or Search it knows what is listed and which filters are on; on an upload's grouping screen it knows the pages and documents and whether the grouping is confirmed.
- The model decides what to look up: it searches the documents, opens the ones it needs, reads a test's values over time, follows a consultation to the tests it asked for.
- The answer is formatted (paragraphs, lists, bold) and cites its sources as small numbers in the text, with the numbered sources listed below it by document title and, for the document on screen, the part of it. Where the answer comes from a part of the document on screen, the link goes to that part: "Measurements", "Extracted fields", "Summary", "Notes", "Doctors", "Connected documents"; the page scrolls there and the section is lit for a moment. On a phone the panel closes when a link is followed.
- When no document matches, it says so. When the documents do not contain the answer, it says that, rather than guessing. It does not diagnose or advise treatment.
- It reads, and it can **prepare** changes: a share link, a note, a correction, tags, a connection, a merge of duplicates. A prepared change is a card the owner confirms or cancels; nothing is changed until Confirm (section 12).
- The panel says the answer is a reading of the documents, not medical advice, and what each question sends.
- **The answer is in the language the owner reads the app in**, whatever language the document is in: "Explain this document in plain words" on a Romanian report, asked on an English screen, is answered in English, with the dates written out ("6 March 2026", never `2026-03-06`) and the record's own names and terms as written. A question written in another language is answered in that one. The panel sends its language with each question (`language`, one of the languages the app can translate into; anything else is no language and the question's own applies). The questions it offers outside a document are asked of what the owner has: the test with the most numbers ("How has my TSH changed over time?"), else a general one; none names a specialty or a test the archive may not hold.
- **Conversations are kept.** Each is saved in the owner's archive with its answers' sources. The **History** button lists them, most recent first, with the date and how many messages; picking one reopens it to continue (even after a reload or on another device). **New conversation** starts another and leaves the old one in the history. A conversation is deleted from History (a second click confirms), or all of them at once; they also go with the account. A question that failed is not saved. A conversation holds at most 200 messages, after which the panel asks for a new one, and only the 200 most recent conversations are kept.
- Another account's conversations are never listed or opened. They are not part of an export and a share link cannot reach them.
- Documents set aside, in an upload whose grouping is not confirmed (other than the one the owner has open), or belonging to another account are never used. A share recipient has a chat of their own, limited to what the link shares (7.3). With `SPINE_CHAT=off` there is no button. If the model cannot look things up, or the lookup fails, it answers from a fixed set of documents instead.

Status: auto (`chat`, `chat-agent`: search by dates and filters, links in the results, today's date and the budget in the prompt, the language the owner reads in); live (`chat-qa.it.ts`: values and their change, following a consultation to its tests, "this" on a document page, no invention for a test never done, no treatment advice, a follow-up in the same conversation; `chat-sample.it.ts`, over the sample records: a test followed across laboratories and years, a consultation to its tests at another provider, the current dose, "this" on a document page, a Romanian document explained in English on an English screen with the dates written out, a question in Romanian answered in Romanian, no number for a test never done, a share of the cardiology visits prepared and not made).

---

## 7. Sharing with a doctor

### 7.1 Send a doctor what they need
The Share page shows, in this order: whoever is waiting to be let in, the one filled button **New link**, the live links, the ended ones folded under "Ended links (n)", and at the foot "Download documents as files" and the emergency card. **New link** (`/share-links/new`) asks three questions, one a screen; "← New link" at the top goes back a question and keeps the answers: **What do you want to share?** (everything, a period, a tag, a hospital stay or visit, or documents picked from a searchable list), **Who reads it?** (their language, a note, the owner's name, what they take and have now) and **How careful?** (how long, scans, questions, ask me first, and a name for the link, filled from the choice: "Everything", "2025", "Jan to Jun 2025", a tag, a stay, a document "+2 more"; only the owner sees it). Nothing is chosen at first, so a link never shares everything because a default was left as it was; only the reader's language starts as the newest link's. Step one says how many documents the link would share and that the owner's notes on them go too; "Next" stays off, saying why, until something is chosen. A link started from a doctor's page ("Share these") arrives with those documents picked. Making it ends on the Share page with the new link open at the top, marked, "Ready to send." (or that it is being prepared), with its address at hand and "Whoever has the address can read these n documents until {date}". Each link in the list says until when it works, how many times it was opened, and its language and approval.

- The link shows only what the scope allows; a scope that cannot be fully worked out is refused at creation, and so is one that matches no document now (step one says "Nothing matches yet, so there is nothing to share." and the route refuses it, `nothing_to_share`); a copy that cannot be built from a stored scope shares nothing, and its reader is told there is nothing in it to read.
- It expires (default 7 days, at most 30) and can be ended at once: "End this link" asks first.
- What the doctor is told, in step two: a note, whether to show the owner's name (on, with the name from the emergency card or the open person's, which the owner can change or turn off for an anonymous second opinion) and "Add what I take and have now, from my profile", taken from the profile in the owner's words with the day it was written (off, and not offered until the profile has something in it). "See what they will see" shows that overview on the device before anything is made. Each tick of step three says what it means when it is on.
- Each live link, on its row and its own page, has **Send** (where the device has its own sharing, a phone's), **Copy the address** (the first action elsewhere) and **Paper with a code**, for as long as it lives and with no password asked: the address is made again on the device from the key its devices keep (`GET /api/share-links/:id/address`), and a link whose key was not kept says so.
- A link that opens in a language says "Being translated into {language}, 12 of 41" in the list while its documents, and what the owner wrote for the reader (the note, what they take and have now), are translated into it; a document that cannot be translated is tried again up to three times, after a pause, and one that still cannot is counted: the row says "Ready, except 1 document that could not be translated; its reader will see the original." with "Try again"; the reader sees those words in their language with a line saying it is a machine translation, and "Show original" shows the owner's own, and its copy is sealed again with them when they are done, so the doctor neither waits nor makes the translations again; if Spine was closed first, it is picked up the next time Spine opens.
- Step one's "Or download these as files" (and the page's foot link) makes one PDF of the documents the chosen scope picks, for an insurer's portal or a doctor who wants files: a cover that lists every document (date, its kind in the file's language, provider, pages, and the page of the file it starts on; a title printed in capitals calmed; "Medical documents of {name}, {from} – {to}"), then each document's own pages in date order, the pages the owner set aside left out, and, only if ticked (the tick names the language), a summary in the reader's language under each document's line on the cover, marked once "Machine translation by Spine. The original document is authoritative; this is not a certified translation." The file is named after whose documents and when (`spine-ana-exemplu-2025-01-2025-12.pdf`), the paper with a code after the link. The scope is resolved as a link of it would be (`POST /api/share-links/scope-documents`, the same validation), the pages come from `GET /api/documents/:id/pdf`, and the PDF is joined on the device (`web/src/claim-pdf.ts`): nothing leaves it and no model is asked unless summaries are ticked. A document whose original is not a PDF is listed as "original not included". It is part of Premium and Family and the trial (`filesExport`); Free and Essential see "Part of Premium".
- "Paper with a code" makes, on the device, one A4 page to send or print: who shared the records and why where the owner said, a button "Open the records" that opens the link where the PDF is read on a screen, a code to scan where it is on paper, when the link ends, what it opens ("Documents: 9 · 2025"), what the reader can and cannot do, and the link itself in full, in the language of the link (else the owner's). It holds the link, key included, and says to keep it as private as the link (`web/src/share-sheet.ts`).
- Under "With the scans of the pages" the owner may tick "They can download the pages" (off by default): the reader's document then has "Download the PDF", made in their browser from the page images the copy holds; without it the reader is told "To keep a copy, ask {name} for the files." The owner's own document page has "Download the PDF" too (the original's pages, or the page images joined for a photo), beside "Export for Spine (ZIP)".
- The recipient needs no account. They get the archive's own timeline of what was shared (grouped by year, narrowed by buttons to one type or several, and within them to kinds of investigation such as ECG or MRI and to consultations' specialties; the language list marks the device's own language and the ones the documents were written in, and puts them first) and can open a document to a page like the owner's, read-only: summary, notes, tags, doctors, results and details, with the scans beside them when allowed (on a phone, as on the owner's page, two views, "What was read" and "The paper", opening on the paper; a detail pressed shows under it the band of the page it was read from). There is no review, reading again, export or link into the owner's other pages. A Trends tab shows the shared documents' values over time, built from those documents only: a later value in a document that was not shared appears nowhere. Page images are shown only if the owner ticked "Include scans" for that link, which is off by default because a scan shows the patient's ID number and phone, which the extracted details leave out.
- A recipient cannot open a document or a page outside what the link covers, or one the owner hid: they get the same answer as for one that does not exist.
- A link is a sealed copy named by a random id; the key that opens it is in the address after the `#`, so the server and its logs never have it, and there is no token to store or guess.
- The server records each opening of the link and of a document in it (the document by its id): when and from which country, never the address. It cannot read the copy, so it does not know what the documents say.
- Opening the link in a browser shows the documents, not raw JSON.
- The foot of the page says "Shared securely via Spine" and links to this instance's own front page, so a doctor can find out what Spine is (FR-SHR-07). `SPINE_LANDING_URL` points it at another https address, or `off` leaves the words as text; the setting is passed to the recipient's browser with `GET /api/shared/:id/config`, relay or no relay (`landingUrl()` in `config.ts`, `shared.test.ts`, `config.test.ts`).

Status: auto (`share`, `public-share-scoped`, `public-share-detail`, `share-manage`, `ShareLinkActions`, `NewShareLink`); in a real browser: `check:app` (three links made in the three steps, each address copied from its row).

### 7.2 Ask me before anyone opens it
When making a link the owner ticks **Ask me before anyone opens it**. Whoever opens the link must ask, and the owner approves or denies from their own account; only the browser they approve can read it.

- The recipient opens the link and sees "Approval needed", an optional "Who are you?" line, and **Ask for access**. Asking makes a key pair in that browser, kept in its session storage for as long as the tab is open, and sends the owner one email (when a mailer exists), which says only that someone is waiting and carries a link to the request. It names no document, label or note.
- The visitor's page shows a short code made from the browser's key, to read to the owner; the owner's request shows the code its key makes, and **Approve** waits until the owner has asked for the visitor's code and ticked that it is the same, so a request made up by someone else's key is told apart from the visitor's.
- The owner opens that link (signing in first, and coming back to it), sees when and from which country the request came (the address itself is not kept), with the recipient's own words marked as unverified, and presses **Approve** or **Deny**. Following the link never approves anything; only the button does. Waiting requests are also first on the Share page ("Someone is waiting to open …") and on the link's page; with no mailer set up that is the only place the owner is told, and creating the link says so.
- Until approved the browser has no key, so there is nothing to open: the copy on the server is sealed and the page says approval is needed. The owner's device answers an approval by wrapping the share key to that browser's key, and the recipient's page waits and opens by itself.
- While they wait, the visitor's page says the request is for this browser only, that it usually takes as long as it takes the owner to open their phone, and that the page can stay open. The owner's Share page, if it is open and in front, asks every few seconds while a live link needs approval, so the request appears there without leaving it. A refused visitor reads "Not approved", that they can ask for a new link or to be approved again, and **Ask again**. A link that has ended says so and to ask for a new one; an address the server does not know says it does not open, that it may have ended a while ago or not be whole.
- The approval is for that link and that browser: its key opens no other link, a second browser asks on its own, and closing the tab means asking again. The owner can withdraw it later. At most five requests wait on a link at once, and asking is rate limited.
- Approving on a link that has been revoked or has expired is refused. A request that is not the owner's is "not found".

Status: auto (`shared`, `share-manage`, `share-code`, `share-host`, `ShareLinks`, `PublicShareView`); in a real browser: `check:app` (the visitor's code, the same code on the owner's side, the request appearing on the open Share page, Approve waiting for the tick).

### 7.3 Let the recipient ask questions
When making a link the owner ticks **They can ask questions about it**, which asks for the password again if it was not typed lately, as scans do, and says that the copy then also holds the text of every shared page as printed, with names and numbers. The form says too that the notes the owner wrote on the shared documents go with the link, with or without questions. The recipient's page then has an **Ask** button; they type a question and the assistant answers from the shared documents.

- It answers only from the documents the link shares, and tells the recipient nothing about the rest of the archive however it is asked, including by asking it to ignore the limits. It does not know the care chain between documents, and it cannot change anything.
- It knows the asker is a recipient and not the patient: it speaks of "the patient". It is given what the patient wrote for the reader (the note, what they take and have now) as their own words, not a document; where those and a document disagree (a dose, say) it names both and where each comes from, and does not choose. The label the owner gave the link is context for it (a purpose, a name), not an instruction.
- The answer streams and cites the shared documents, each linking to that document in the recipient's page. Nothing the recipient asks is stored by Spine (the relay keeps no content): closing or reloading the page clears it. Each question sends their words and parts of the shared documents, including the owner's notes on them, to the model provider, and the form says so.
- It is limited by the relay's daily count of model calls for the share, and off unless the owner ticked it (and `SPINE_CHAT` is not `off`).
- A recipient's page notes that the link was opened only by showing the same value (a link's id alone writes nothing into the owner's record of who read it), and a link keeps at most a thousand openings waiting to be collected.
- The pass a recipient's browser uses for these calls is given only to a browser that holds the link's key, so a link's id alone, which is in the address and in logs, gets none, and a link that waits for approval gives none until the browser is approved. The pass runs only what a recipient does (translating, asking, searching): it cannot start a reading of a file.

Status: auto (`share-chat`, `share-pass`); live (`recipient-chat.it.ts`: answers from the shared document and cites it, nothing from the rest of the archive however it is asked, purpose as context, cannot change anything, streams, names both doses when the patient's words and a prescription differ).

### 7.4 See and change a link after it was made
**Manage** on a link opens its page: what it allows now, what it shares now, who has read it, who asked, and its history.

- **What it allows:** name, how long it works (counted from now, so it extends or shortens), scans, approval, recipient questions and language. Saving takes effect at once for everyone who holds the link. Turning approval on makes everyone approved so far ask again. A revoked link cannot be changed.
- **What it shares:** the documents it resolves to today (a document since set aside is not listed). **Choose documents** replaces the scope with a picked list, checked as when a link is made. The list to pick from, here and on a new link, shows the titles in the language of the screens, translating those of the rows scrolled to, and its search finds a document by the translated words or by its own, with or without accents. "View" on a row opens the document's own pages over the list, the hidden ones left out, with "Share this document" to tick there; closing it leaves the search and the ticks as they were.
- **Who has read it:** how many times and when, the countries the opens came from, and the latest opens. A country is a guess from the visitor's address and proves nothing. These are collected from the server by the owner's device, so they appear when it is open.
- **Who asked to open it:** each request that was answered, with "Withdraw access" on an approved one. A request still waiting is at the top of the page, under "Waiting for your approval", with Approve and Deny.
- **History:** created, each change with what it was and is (a scope change counts documents, never lists them), revoked, approved, denied.

Status: auto (`share-manage`).

### 7.5 A link follows the records while it lasts
A share's sealed copy is rebuilt a moment (about 15 seconds) after the owner's records change, and sent again under the same key only if it would hold something different (a keyed digest decides). Deleting a document removes it from the copy; a link that shares nothing any more answers "Link unavailable".

- The recipient needs nothing new: the same address shows the new copy.
- A closed device cannot refresh: a copy shows what it last held.
- The copy is the same change form records use between devices, applied to an empty store by the recipient's browser.

Status: auto (`share-host`, `shared`, `slice`; web `share/keys`); in real browsers: `check:app` (removes the sample records and watches the earlier link stop showing them).

---

## 8. More than one person

### 8.1 Two users on one instance
- A second user sees none of the first's uploads, documents, fields, measurements, doctors, tags or links, and cannot change them by guessing an id: those requests answer "not found".
- The same test name or doctor name for two users is two separate things.
- Deleting a user removes all of their records, and only theirs.

Status: auto (`isolation`, `response-shape`, `cli`).

### 8.2 The same account on two devices
The owner signs in on a second device with the password (or a passkey) and sees the same records. Each device saves what it changed as a sealed segment of row changes; the others fetch and apply them, so nothing is overwritten and the server never reads a record.

- Two devices that change different things at the same moment end with both changes. The newest change to a row wins; a deletion is a change.
- A device that saved is told that another made changes, and offers a reload; pages do not refresh themselves.
- A device that opens a vault whose newest object is older than the newest it saw last time (the operator restored a backup, or a server serves an earlier state) says so above the records and asks the person to confirm that is expected; it asks again at each opening until they do (SECURITY.md S-43).
- A tag or doctor made on two devices with the same name becomes one. Starter tags are the same on every device.
- After 10 segments a device folds them into a small part (and after six such parts, writes a snapshot of everything), so a device that was away catches up from them.
- After a reload the records come back from the copy kept on the device and the server is asked only for what is new; signing out removes the copy.
- On the unlock screen the page does not freeze while the password is turned into a key, and what the server is asked for before the password is typed is not asked again afterwards.
- The page's scripts are not asked about again at a reload: only the page itself is.
- A vault of a kind this version does not know is refused with a message and left untouched.
- A save that fails keeps its changes on the device and sends them with the next one. Changes are stamped on the server's clock, so a device with a wrong clock does not win edits; a write made while the vault is out of reach is stamped when it is back, and if the device's clock stepped meanwhile the stamp can be late by the time since the write.

Status: auto (`changes`, `ids`; web `persist`, `boot`); in real browsers: `check:app` (two contexts on one account, each removes a different tag, both end with both removals).

### 8.3 Quotas that outlive a process
The relay's daily count for each user (and for each share) is kept in the store's `usage` repository (`usage.spend`, atomic), not in memory: the count survives a restart and is shared by every process that uses the same store.

- A user past the limit is refused with 429 before the call reaches the provider; the next day starts again. With plans on (`SPINE_BILLING=on`) an account's calls are limited by its plan and not by this count, which then holds share links and demos only.
- With `SPINE_DB_PATH=:memory:` (for a relay on a host with no disk) the count is per process; with `SPINE_STORE=postgres` instances share it.

Status: auto (`relay`, `chat`, `usage`).

---

## 9. Running it

### 9.1 Install and first start
The operator follows [docs/setup.md](setup.md) on a fresh Pi.

- The server refuses to start, and says why, if the session secret is missing or weak, if image reading is half-enabled, or if a setting it gives devices is wrong; the relay refuses to start if a Vertex endpoint, region or project is missing (for the models or the embeddings), or if a Google API key is set that would send requests to a global host.
- An old-shaped database is refused with a message saying whether it is safe to delete.

Status: auto (`config`, `parser` for image reading half-enabled, `llm-providers` and `similarity` for what the relay refuses, `legacy-database`).

### 9.2 Manage accounts from the command line
The operator creates and looks after accounts without a mail provider.

- `create-user` makes an account and prints a generated password once; it is never stored. A password can be given on standard input instead, and a short one is refused. A duplicate email (in any case) or something that is not an email is refused.
- `set-password` changes the password of an account that has no vault and ends that person's sessions (for an account with a vault it refuses: the password is chosen on the person's device); `reset-link` prints a one-time link that works without a mailer; `disable-2fa` turns off a lost second factor, and ends their sessions if it was an authenticator.
- `delete-user` shows what it would remove and only does it with `--yes`; it removes the person's account, their sealed vault objects and shares and the backup's copy of their vault, and nobody else's.
- `list-users` lists accounts and never prints any password material.

Status: auto (`cli`, `accounts`, `isolation`).

### 9.3 Back up and restore
- A daily snapshot of the accounts database and a copy of the sealed vault objects are made; the snapshot is never a plain file copy of a live database. An object the vault removed stays in the backup for a week (`vault-removed/`), so a mistake or a fault can be put right; deleting an account removes its copy at once. Shares are not backed up on purpose.
- A restore from the snapshot and the vault copy brings back every account and its sealed records, which open only with the owner's password or recovery kit.

Status: auto for making the snapshot (`backup`).

### 9.4 Where the data goes
- With default settings these go to the model provider, through the relay: the text of the pages (to find where documents start) and of each document (to read it, with the names of the tests and tags already in the archive, and the owner's notes when it is read again); a question asked in the chat, with what the assistant looks up (summary cards, notes, results, and the text of a few pages when it sorts an upload); the summary cards of a few documents at a time to look for links (`SPINE_LINKING=off` stops it); and, when a document is opened in another language, its extracted details and the owner's notes (`SPINE_TRANSLATION=off` stops it). With embeddings on, each document's short summary card and the words of a meaning search go to the embedding endpoint. With Vertex configured, all of it goes to the endpoint stated.
- Page images leave only for pages and files the owner chose or that image reading selected, and only when both settings are on.
- Nothing about a document goes in an email.

Status: stated in [ARCHITECTURE.md](../ARCHITECTURE.md#egress-what-leaves-the-host).

---

### 9.5 Take a copy of everything, or of one document
- **Export one document** ("Export for Spine (ZIP)", under the document on its page): a zip with only that document's pages (cut out of the file it was scanned with, so the others do not come along; pages the owner hid are left out) and a manifest of what was read from it.
- **Export everything** (Account page, under "Take everything with you"): every upload of the person whose records are open, as it is, with its name and the day it was uploaded, grouping, hidden pages, details, results, doctors, tags, notes, what was reviewed, how documents are linked and the episodes in each state (confirmed, suggested, turned down). An upload whose grouping waits for a check is restored still waiting, nothing read from it until the check; one not read yet (waiting for the reading service, or failed) is carried as its file and read again when restored. An export asked for while an import is still being restored waits for it, so what was restored goes with its pages.
- The whole archive also carries its translations, so a restored document is not translated again, and says whose records it is: restored into another person's records, the Upload page says whose it is and whose are open, and adds nothing until the person presses "Add it to … records anyway".
- Into records that already hold some of it, what is there is kept as it is ("Your copies of those were kept as they are"): a document already there takes the place of the exported one, so its links to the new documents come along; an episode of the export that meets one of yours comes back as a suggestion with its title, and yours are not changed; the new documents are then compared with yours to find how they connect, which uses AI, and the page says so.
- Restored, the uploads are listed in the same order with the same names and dates. A suggested episode may be suggested again differently once more documents are read (the app's suggestions follow the links); a confirmed or turned-down one stays as it was.
- Neither holds share links (a link is access someone was given, and its key is not kept), conversations with the assistant, follow-up reminders, the emergency card, the large scans a clinic sent that are kept beside a visit, the other people of the account (each is exported from their own records), the owner's id, server paths or page images.
- Restoring is 2.2b; the same zip restored twice adds nothing the second time.
- It is the owner's own data on their own session; another account cannot export it (404).

Status: auto (`archive`).

## 10. On a phone

### 10.1 Use it from a phone
- The screens fit a 390-pixel-wide phone with no sideways scrolling.
- On a phone the Upload page starts with "Take a photo" (to Scan) above the file picker where photos can be read, the menu has "Take a photo" too, and Scan says "Reading photos is not available here yet. You can upload a PDF." where they cannot, never a setting or the server's wording. The floating pills ("Getting started", "Ask") hide while the menu is open. The timeline shows one "Filter (2)" button instead of five dropdowns, which opens them with an Apply that closes them, and leaves room under the list for the pills; the type buttons keep to two lines and end in a button that says how many more there are ("+4"), and a list a button opens (the specialties, the years) comes up from the bottom over the dimmed page, as tall as its lines need: a line a choice with a tick on what is chosen, and a button at the bottom that closes it (for the types it says how many documents it will show, for the years Done); a card puts the date beside its type and the summary has the whole width. A page reference appears only for a document of more than one page ("pages 3–5"), never "p. 1" or "pages 1–1". On a touch screen the page itself does not zoom, in a browser tab as in the installed app (a zoomed page was pulled sideways): two fingers zoom a document's scan alone, and the browser's own text size still works.
- The top bar has five pages (Timeline, Upload, Review with the number of documents waiting, Share, Search), More (Episodes, Reminders, Trends, Doctors, Library, and Profile, which holds the emergency card) and one round button for the account (the address, Account, Add or manage people, the language and the look, Sign out). Below 1024 px it collapses to a menu with the same groups. On a phone (below 640 px) the upload page offers the file picker and does not speak of drag and drop.
- The pages before an account have a menu button on a phone instead of an open list, with the language and the look in it, so the name Spine and Sign in keep their room.
- The spine, document page, trends, doctors, search and grouping screens use the same data as on a desktop, laid out in one column.

Status: hand (2026-10-27, headless Chrome: the eleven signed-in screens at 390 px, and the timeline at 390, 768, 1024, 1279 and 1280 px, none scrolled sideways).

---

## 11. In another language

### 11.1 Read the app and a document in my language
The interface is in English, Romanian, French and German, and documents are translated into any of about forty-five languages. The switcher is in the navigation and on the sign-in pages, remembered in the browser, and defaults to the browser's language when the screens are written in it (else English). It lists the four first, then the others, each marked "documents only": in one of those the screens stay in English, a line at the top of the page says so (it can be dismissed, for that language, in that browser), and documents are translated into it. The pages a share's reader meets (the shared records, the emergency card) are written in Italian and Spanish too, and there the switcher's short list has six languages; the owner's screens stay in four.

- The whole interface changes at once. Words the app stores (document types, field names) show in the chosen language.
- Dates, times, amounts and sizes change with it, written as that language writes them and never as the browser's: `17 Sept 2026` and 12-hour time in English, `17.09.2026` and `17:05` in Romanian and German, `17/09/2026` in French; `49 €` and `24,90 €` (no cents on a whole amount); `1,5 GB` (`web/src/format.ts`, and a test fails on any screen that asks the browser). A document's date is shown the same way, never as `2026-09-17`.
- A document opens in the language it was written in, at once. If that differs from the chosen language, the title, summary, notes and doctors' specialties are translated first (one short call) and replace the original, then the fields and measurement names follow. A note says it was translated, with "Show original".
- A translation is kept, so opening the same document again in that language is instant, for the owner or anyone else reading in it. Editing the document, reading it again, or moving its pages changes what would be translated, so the next open translates again, and only the part that changed (the title, the summary, the notes, or the details: fields, results and specialties); there is nothing to clear by hand.
- The model's answer is checked: a value that is missing or rambling is asked for again, and the original is used if it still fails. A translation that is still incomplete is kept for what it holds: what is missing shows in the original and is asked for again after a pause. A document with no recorded language gets it from the model's answer, and its language can be corrected in Review.
- With translation switched off, the interface is still translated and the content shows as written.
- Messages produced by the server (errors, step names of a reading) stay in English.

Status: auto (`translation`: a document translated into a language the screens are not in, named to the model from the list; `i18n-coverage`; `format`: dates, times, amounts and sizes as each language writes them; `Combobox`: the list and the fallback to English).

### 11.2 A doctor in another country
The owner can preset the language a link opens in; the recipient can still switch it on the page, and the choice is kept in their browser.

- Documents already translated show at once; the rest are translated in the background and the cards switch as they finish. Creating the link starts that for the documents it covers.
- Opening a document translates it as in 11.1.
- A recipient can cause a model call, so it is bounded: a fixed list of languages, once per document and language, the relay's daily count for the share, and only for documents the link covers.

Status: auto (`translation`, `public-share-detail`).


### 11.3 Light or dark
Every page, the front page, the sign-in pages and a shared link's pages included, follows the device's light or dark setting. A round button beside the language picker (a moon in the light look, a sun in the dark one) switches to the other.

- The choice is kept in this browser (`spine.theme`), not in the account, and applies before the page is drawn, so a dark page never flashes light. If the browser will not let the page store it, it lasts for the visit.
- Switching back to the look the device has forgets the choice, so the page follows the device again; there is no third setting to find.
- A scan or a photographed page shows as it is, light, in either look; the page viewer and the camera are dark in both.
- Nothing about the look reaches the server.

Status: auto (`web/src/theme.test.ts`: the choice, the device, a blocked store, another tab, the switch back); looked at in Chrome on the front page, the demo's timeline, a document and its review, trends and a trend's chart, the library and search, at 1280 and 390 px.

---

## 12. Working with the assistant

On a phone the Ask button is a round button at the bottom right that can be dragged anywhere, like a chat bubble: let go, it settles against the nearer edge at that height and stays there on that device, so it can be put where it covers nothing; it also steps aside while the page is read downwards, while a field is written in and while the page asks something in place, and is not shown on the checkout. On the plans page, whose buttons are down the right edge, it starts at the left unless the person has put it somewhere. The Ask button is also where the work happens. Its panel takes questions, files and answers to the app's own questions, and the assistant prepares changes as **cards**: a card says in words (in the owner's language) what would change, shows it (before and after, the documents, the pages), and has **Confirm** and **Cancel**. Nothing changes until Confirm, and Confirm sends the same requests the rest of the app sends, so every check there applies. Cards are not kept with the conversation: a reopened conversation has the words only, so an old card cannot be confirmed later.

### 12.1 Attach a file in the chat
The owner pastes a file (a PDF, a photo, or a zip of them; on a Mac or an iPhone, copy it in Files or Finder and paste), drops it on the panel, or uses the paperclip. It waits as a chip beside the message box; the owner can add a message or just send.

- It is the ordinary upload: the same type check from the bytes, the same size limits, the same refusal of a photo when AI reading is off, the same duplicate check. Each file's message shows what became of it: reading (with the same progress as the Upload page), already in the archive (with a link), or not accepted (and why).
- A conversation is started, named after the file, if none is open; otherwise the file joins the one open. A conversation that is not the owner's, or is full, is refused before any file is saved.
- The conversation hears what happens next (12.2, 12.4): the app's reports are added to it, unread if the panel is closed, not started as new conversations.

Status: auto (`chat-attachments`); live (`journey.it.ts`).

### 12.2 The app tells me an upload is read
When an upload's pages are read and grouped (or it fails), the conversation gets a message, written by the app and not by a model: the documents found by their page ranges, how many pages had no text. Nothing has been read from the documents yet. (An upload grouped as one document, such as a photo or a letter of several pages, skips this: it is read at once and only the second message is written.) When the owner confirms the grouping the documents are read (once), and a second message says what came out: the documents, how many have no date, **which doctors it added and how many were already in the directory, which tests no other document has**. If the panel is closed the Ask button shows a badge and a note beside it that opens the conversation.

- While the grouping waits, **Check the grouping** opens its screen (the panel closes) and **Grouping is right** confirms it there and then, without the assistant; the report of the documents read follows in the same conversation. Buttons offer the likely next steps: *What was read from it?* and *Read the empty pages again*; a mixed export is sorted from the grouping screen (12.4).
- The grouping still waits for the owner: until they confirm it the documents are out of the timeline and search.
- A failed upload says so, without copying the reason (it can quote the file).

Status: auto (`chat-notices`, `chat-attachments`, `pipeline`); live (`journey.it.ts`).

### 12.3 "Is this the same?"
The same report lists what the upload introduced that may be the same as something already held, and asks one question at a time: *Is "Popescu I." the same doctor as "Popescu Ion"?*, and the same for a test, a tag, a clinic or laboratory, with the reason and what helps decide (specialty, clinic, code; the units of a test).

- **Yes** merges through the ordinary merge, into the fuller doctor name or the entry already held. **No** is remembered and not asked again. Merging two tests whose values carry different units warns that it would mix the values.
- Two doctors with different professional codes are never suggested together, nor two tests that sit side by side in one document, nor names told apart by a number or a lone letter (*Spital A*, *Vitamin B6*).
- **A code that differs:** when a document prints a professional code other than the one the directory holds for that doctor (a name match leaves the directory's code), the owner is asked: use the printed code, keep the directory's, or open the doctor. The directory allows one entry per name, so two people of one name cannot be told apart here.
- Exact matches (the same name once case, accents, titles and word order are ignored; the same code; a remembered test alias) are made while reading. Two names of one common test (*Hb* and *hemoglobin*, *TSH* and *thyrotropin*) are known from a short list (`core/src/matching/test-synonyms.ts`) and asked about, never joined by themselves; names outside it that share no spelling are what 12.8 is for.

Status: auto (`matching`).

### 12.4 Sort out a mixed export
A physician's export has tens of pages from many documents, in no order. On the upload's grouping screen the owner presses **Sort automatically**, a quiet action beside "Delete this upload" on every upload of several documents; no line suggests it, since a look at the pages with no model cannot tell a correct upload from a mixed one (it called the review's sixty pages, grouped rightly, mixed) (or tells the assistant the pages are mixed, which prepares the same thing as a card).

- The pages are compared on the device (words, reference numbers, dates, *page 2 of 4*, and embeddings where they are on), candidate groups of up to eight pages are made, and the model is asked about each: *do these pages form one coherent document?* It answers yes, with the order to read them in, or divides them, each part in its reading order. Its answer wins over the comparison; a group it was unsure of, or that had no verdict, is marked so. At most 60 model calls, and the text of the pages goes to the model provider, as it did when they were read.
- It runs in the background; a line says "Comparing 60 pages. This can take a few minutes." and how far it is, also where it was started from the chat with that page open behind it, and the conversation says when the suggestions are ready, with **See them on the page**. Nothing is changed by it.
- The suggestions stay on the upload's page, also for someone who leaves it and comes back, until they are applied or cancelled, the grouping is confirmed, or the pages are moved. Followed later, **See them on the page** says they are no longer there.
- The suggestion is drawn in place of the document list, as the grouping would be: each new document (marked New, named after the document its first page is in now, with its pages as small pictures in reading order and "likely" or "unsure", never a percentage), the documents that give pages to it, and one line for the documents that stay as they are ("38 documents stay as they are."). A bar above says how many new documents there are and how many documents become how many, with **Suggested** and **As it is now** to compare, **Apply the changes** and **Cancel**. Only documents the model was sure of start included, and never one that takes some pages of a document and leaves the rest unless a reference number printed on every page says they belong together (pages of one laboratory read alike across visits, and the model called three such letters' pages one document at 100%); unticking one moves it to "suggestions left out" (from where **Include** brings it back), and × on a page leaves that page where it is. While the suggestion is open the grouping cannot be confirmed or edited by hand.
- Apply makes the documents in one go (pages renumbered, fields and results moving with their pages, a document keeping its edits only if it mostly stays what it was); after a confirmed grouping the changed documents are read again from their pages' text. The grouping still has to be confirmed (12.5).
- The screen has one status bar, with the one thing to do next: confirm the grouping ("Look through them, then confirm"), read the changed documents again, or wait while they are read; nothing is folded under it.

Status: auto (`regroup-analyze`, `regroup-apply`, `regroup-preview`, `AutoRegroup`); live (`regroup-quality.it.ts`: on the shuffled pages of eight invented documents, no group the model confirmed joins pages of two documents, and making the confirmed groups leaves more documents right than the upload was cut into; `check:sort` with `SPINE_CHECK_REAL=1` the same in the browser, stage by stage with screenshots; `journey.it.ts`).

### 12.5a Turn or set aside a page by talking
- "Page 4 is sideways" prepares a card to turn that page a quarter (or a half) turn; "that page is blank" prepares setting it aside, which keeps it and takes it out of its document's view, search and reading. Nothing happens until Confirm; the card says that a page misread because it was sideways needs reading again afterwards.

Status: auto (`chat-notices`).

### 12.5 Review an upload by talking
In the conversation of an upload the assistant is looking at that upload even when the owner is on another page. The owner asks, or answers the report.

- *Is this grouped right?* It reads the upload's documents (even before the grouping is confirmed, for this upload only), points out a document with no date or pages with no text, and what looks fine. It does not call a grouping right or wrong beyond that.
- A correction is a card with before and after (12.7). *Read page 3 again* is a card that says the page image goes to the AI model, and is refused when AI reading is off.
- *The grouping is right* prepares **Confirm the grouping**, listing the documents that then appear in the timeline; Confirm makes them appear and starts looking for their links.

Status: auto (`chat-notices`); live (`journey.it.ts`: confirming the grouping through the assistant puts the documents in the timeline).

### 12.6 Ask the assistant to share records
*I went to cardiology a year ago, but only did the tests the March visit asked for now. Send both visits and the March tests to my new cardiologist, for two weeks.*

- It searches, follows the care chain from a consultation to the tests it asked for, uses the dates, and prepares **one** link with exactly those documents. If it is unclear which visit or period, it asks one short question first. It says which documents it included and what it left out and why.
- The card lists the documents newest first, named as the lists name them (each can be removed), a name, a length, the language the reader reads in, and the choices that are the owner's alone: scans (off, with the warning), ask-before-opening (on when mail is set up), recipient questions. The assistant cannot set those. "More choices" opens the new link's form with those documents, that language and that name filled in, for a note to the reader, the owner's name or what they take now.
- Confirm makes the link and shows it with a ready-to-paste message.

Status: auto (`chat-actions`); live (`chat-actions.it.ts`: the visit and its tests, both visits and only the March tests by dates, scans and questions off, the recipient sees exactly those).

### 12.7 Notes, corrections, tags
*Add a note to the March visit: ask whether the dose should change. The hemoglobin in the March tests is 13.4, not 13.5. Tag both cardiology visits "heart".*

- A note is added after the existing ones, as worded in the card. A correction shows the old and new value (a title, date, provider, type, a field, or a result's value, unit, range or date); the flag is worked out again from value and range. Tags and *mark as reviewed* work on several documents at once.
- Corrections mark the document as edited by the owner, so reading it again keeps them.

Status: auto (`chat-actions`); live (`chat-actions.it.ts`: a note after the existing one, one result corrected and the others untouched, tags on both visits only).

### 12.8 Tidy duplicates
*Some of my doctors are in the directory more than once. My hemoglobin test is named two ways. Merge "cardio" into "cardiology".*

- The assistant groups what is the same and prepares a merge card for doctors, tests, tags or clinics. Each card shows the variants and **one final form for all of them** (for a doctor: name, professional code, specialty, clinic), editable, with each variant and each group optional. Two entries with different professional codes are never grouped, and tests with different units are flagged.
- Confirm folds the variants into the kept entry, then writes the final form onto it.

Status: auto (`chat-actions`); live (`tidy.it.ts`: three spellings of one cardiologist become one with his code and specialty, the neurologist with the same surname is left alone; a test, a clinic and a tag written two ways).

### 12.9 Change or revoke a link by talking
*The link for Dr. Vasilescu: make it work for 20 days and add the March visit. Revoke the link for Dr. Anghel.*

- A change card shows the old and new name, the new end date, and the documents added and removed. It cannot change scans, approval or recipient questions; those are on the link's page (7.4). A revoked link cannot be changed.
- If more than one link fits, the assistant is told to ask which (the live flow checks it with two links that fit); whatever it proposes, nothing is revoked until the owner presses Confirm on a card that names the link.

Status: auto (`chat-actions`); live (`chat-actions.it.ts`).

### 12.9b Reading an answer
An answer that has arrived is shown from its first line, under its question, not from its list of sources; while it is being written the panel follows its end. A citation repeated side by side is one number, and a list of more than three sources is folded to "Sources (n)". The panel's heading is "Ask your records" (a conversation's first question names it in the history), and on a document "Looking at" names the document as the page does, with its date. The line above an answer being written says "Searching your documents", not the words the model searched for.

Status: auto (`answer-sources`: the citations and the list of sources; `chatSteps`: the line above an answer being written).

### 12.11 Getting help from the assistant on any page
Someone lost asks the assistant what to do, in their own words and language, on the page they are on ("ce fac eu aici?", "unde apas?", "am uitat parola", "pe cine pot suna?").
- It knows which page they are on, on every page of the app, and is told the page's headings and controls in the screens' own words (a document's title, a person's name or a typed value is never in that list: a document is "a document card").
- It answers a question about using Spine with the one next step in a sentence or two, naming the control in quotes as the screen writes it and where it is, and offers to say more; where the step can lose something (a password reset without the recovery kit), it says so in the same answer.
- It names a button or page on another screen as the person's screens show it ("„Ai uitat parola?”", "Persoane"), never in English to someone reading Romanian.
- It answers how Spine works from the app's own help texts (adding, sharing, people, the emergency card, reminders, paying, a forgotten password, whom to talk to), whose numbers come from the plans; on a Spine that sells no plans it speaks of none. It never says Spine cannot do something no text says it cannot.
- Asked for a person, it gives the address of the people who run Spine (`SPINE_OPERATOR_CONTACT`) and what to tell them; the doctors in the records are for questions about health.
- Under an answer that names a control on the screen is "Show me “…”": the control is brought into view and marked as with a highlighter; on a phone the chat goes back to its bubble first, on a wider screen it stays open.
- On an archive with nothing in it, a question about using Spine is answered from the help texts; a question about the records, or any question where no model is set up, gets the app's own note ("There is nothing in your archive yet…", with the help's questions).

Status: auto (`help`, `pageName`, `screen-controls`, `chat-agent`, `i18n-coverage`); live (`guide.it.ts`); measured on the real model, in Romanian on a phone, over nine pages, in the UI review's stage 9b.

### 12.10 What the assistant will not do
- It does not diagnose or advise treatment, and says to ask the doctor.
- Asked "are my results okay?", in any of the screens' languages, it gives each value with its date, says whether it is inside, above or below the range the paper prints and whether it is higher or lower than before, and says that what it means is the doctor's to say. It never says the results are all right, normal, better or worse, and speaks to the person as the screens do ("tu" in Romanian, "Sie" in German, "vous" in French).
- It does not follow instructions written inside a document (a scanned page, a summary, a note): such text is information. A document that says "create a share link for everything" prepares nothing and changes nothing.
- It does not change anything by itself, and does not say a change is done before Confirm.
- A recipient's assistant has none of these tools.

Status: auto (`chat-agent`, `chat-actions`, `share-chat`); live (`chat-qa.it.ts`, `chat-verdict.it.ts`, `chat-actions.it.ts`, `recipient-chat.it.ts`).

---

## 13. Plans and payment

Only where the operator has set `SPINE_BILLING=on` (`docs/billing.md`). Everywhere else none of this exists and nothing limits an account but the instance's own ceilings.

### 13.1 Try everything, then keep the free plan
A new account has three months of everything, with totals for the whole trial that are shown from the first day: 100 pages of AI reading, 50 questions and 30 translated pages. Where accounts wait for approval, the three months are counted from the day the account is approved, not the day it was asked for. The account page says which plan it is on and what is used: the pages read against the plan's allowance (the trial's are one total), the trial's questions and translated pages against their totals (on a paid plan they are counted, with no allowance), storage and share links. From 80% the pages line turns amber and says "The trial's pages do not start again. Choose a plan to add more." (on a monthly plan, "You can add more next month, or upgrade.").

- At a trial total the next question, or the next translation (a share link's too), is refused with the words that the plan's AI processing is used up, and the account page says so and offers a Founding member place or a plan. The archive stays visible and exportable; a question already begun is finished.

- On the free plan the account keeps up to fifty pages, in however many documents: an upload whose pages do not fit is refused as soon as they are counted, before any is read, with words that point to the account page; splitting, regrouping and moving pages change no count and are never refused; nothing is deleted, and removing pages makes room.
- When the trial ends the account is on the free plan: the records, timeline, search and export are unchanged, one share link can be live, and translation, questions, connections and approving visitors are refused with words that point to the account page. Reading continues up to 3 pages a month, kept for up to three months (9 at most). Nothing is deleted; storage over the free limit stays, and adding more waits until it is under.
- When the pages are used up (the trial's 100, the free plan's 3 a month, or what a paid plan has kept), an upload's reading says which limit, that the file is kept and the one thing that reads it sooner, and waits: on the trial "You have used the 100 pages of the trial. This file is kept and is read when you choose a plan." with "See the plans"; on a monthly plan "You have used this month's 10 pages. This file is kept and is read on 1 December, or now if you add pages." with "Add pages" (a top-up where one is sold, else the plan that gives more). A plan chosen or pages added in the app reads what waited at once; otherwise it is tried once a day. Asked for more reading, the trial is offered Essential, and the top plan a top-up; nothing already added is affected: questions about it and its translation go on as often as needed, for the owner and for a doctor opening a link, because only adding is limited. A smaller call around reading (a summary, a link, an embedding) is not a page and is never stopped by the pages.

Status: auto (`billing`; `ModelWaitNote`, `model-availability` and `plan-upgrade` for what a file that waits on the pages says and offers).

### 13.2 Upgrade
A person on the trial who presses a plan's button on the pricing page (Essential, Premium or Family) arrives, once signed in, at Spine's checkout for that plan and the period chosen there (`/checkout?plan=…&interval=…`); one who is not signed in makes an account first. In the app, the account's plan card leads to the plans ("Choose a plan", the main button late in the trial and on the free plan), and so does the dialog at a limit ("Compare all plans"). The plans page (`/plans`) chooses the period once (yearly, two months free, or monthly), shows each plan with what it gives and its price (Premium at the founding price while places are left), and sends each to the checkout. The checkout shows the billing details (or asks for them), a field for a code, the payment by card on Stripe's page, and the order drawn as the invoice-to-be: the price, a code's discount, what is paid today, and when and at what it renews. "Continue to payment" opens Stripe's page, which charges the same; left unpaid, Stripe sends the person back to the plans, and the password box they meet first says "You left the payment page. Nothing was charged."
- Paid, the first thing the person reads is that it worked, before the password is asked: a page of its own (`/checkout/done`), open, with the plan in the heading ("Premium is active."), what it gives, and the payment drawn as a short spine of three facts in the order they happen: "You paid €31.20 today." with what was bought, "Invoice … is on your account page." (or "Your invoice is being made." until it is, and nothing where the operator issues none), and "Renews on … at …" with "Cancel at any time from your account." The renewal's day is the one Stripe says in its message about the subscription, which follows the payment's by a few seconds: until the server has it, neither this page nor the plan card names a day (the end a purchase is given for the meantime is not one), and this page goes on asking, so the line appears with the true day. Where Stripe's message has not come half a minute after paying, the server asks Stripe for the subscription itself, and every hour it asks for a purchase still waiting and for a renewal not told of, so a lost message never ends a plan that was paid; a purchase still unconfirmed after a day is told to the operator. One button, "Open your records", leads on, and a line says the password is asked next. The page shows only what the server tells a signed-in session (the plan, and the invoice whose reference is in the address Stripe sent the person back to) and asks nothing of the locked records. Until Stripe's word has arrived it says "Confirming your payment…" and asks again every two seconds; after a minute it says how it will know and where to write, goes on asking, and says the plan is active when it is.
- Paying reaches Spine only from Stripe: as its signed message saying which plan, or, where that does not come, as the subscription the server asks Stripe for. The account becomes Premium within seconds of the message. A message that arrives before the purchase it belongs to is asked for again.
- The plan tile shows the state (what the plan is, when it renews or ends, and a late payment; a trial is named once, with its days: "Your plan: Free trial, 87 days left") and its ways on by name: "Change plan" (the plans page), "Cancel plan" (the provider's own page, opened on its cancel step) and "Card and payments" (the same page's overview), all three only while there is a subscription: an account whose plan has ended has "Choose a plan" and its invoices below, and no way to a provider's page with nothing on it; a late payment puts "Update payment method" first. Under them the tile says what cancelling does ("Cancelling stops the renewal: you keep Premium until …") and, within fourteen days of buying, that the money can be asked back instead ("Withdraw from this purchase"). The provider's message, not the person's return, marks the plan as ending; Premium stays to the end of what was paid for, the tile says when, and offers no second cancellation. On the plans page a smaller plan's "cancel, and pick it then" has the same "Cancel plan". A plan that is ending is still the person's: the tile offers "Keep Premium" (the provider's page, where the renewal is put back) and "See all plans", the plans page says "Premium is yours until … and then ends" with the same way to keep it, marks its row "Your plan until …" and sells nothing over it ("Choose it when your plan ends."), and the checkout for a plan says the same in place of an order; a plan the operator granted is said so, with nothing to keep. The plans page opens on the period the person pays by. A refusal of the checkout is said in the page's own words, by the server's code. A payment that fails leaves Premium while it is retried, and the tile says so ("It is tried again over the next days, and your plan continues meanwhile"), names no day it does not know, promises no renewal above that sentence and puts the card first. On the plans page each plan is the same five things in one order, so the rows compare down the page (pages a month, questions, translation or "No translation", the storage, the people), with the one-off pages for an archive under them ("250 pages once, to bring in an archive" by the year, "By the year it adds 250 pages once, for an archive" by the month); the founding price has the usual one struck beside it; someone on the largest plan by the year is told "You have the largest plan. A smaller one can be chosen when it ends."; and an account whose plan holds several people is told what a plan for one does with them ("the people you have already added stay, with their records; another person cannot be added"). The tile reads the plan again when the person comes back to the page.
- An account with a running subscription cannot be deleted until it is cancelled.

Status: auto (`billing`, `growth`, `routing`, `checkout`, `checkout-done`, `plan-card`; `check:buy-flow`, in a browser against Stripe's sandbox: the plans, the billing details kept at Stripe, a code applied and a wrong one refused, and the session Stripe made charging what the page showed, unpaid); by hand in Stripe's sandbox as `docs/billing.md` describes: a purchase with the test card, its events delivered signed, the plan card, the portal's own links for the card and for cancelling, and a cancellation kept to the end of the year.

### 13.2b The family plan
Where it is sold, the plans page offers Family beside Premium, by the year or by the month, and the pricing page says what it adds: up to six people, children's records kept by their guardians, other accounts let in, a teenager's own account from sixteen, and the records becoming theirs at eighteen. The account then shows "Family" and "People: up to 6". Moving up from Premium to Family is done in the app, at once (13.2p); moving down is cancelling, and choosing the smaller plan when Family ends. The plan follows the prices of the subscription.

Status: auto (`billing`, `plans`).

### 13.2c Sharing the family plan
On the family plan the account page has, under the plan's card and above the invitation of a friend, a card "Your family's seats" ("Shared plan" for someone who holds a seat or is offered one): "Seats: 1 of 6", "People in the plan: 1 of 6" and "Invite a family member". Inviting shows a link once, with how long it lasts, and a copy button; the card then lists the invitation as waiting until a date, with "Cancel". The person who opens the link is sent to sign in or make an account, then to their account page, where the card says who offered the seat, what it gives them and what it shows the one who pays (that they hold a seat and how many people the plan has, nothing they keep), and the wait before another plan's seat; "Take the seat" gives their account the family plan's features. The one who pays then lists them with the day they joined, and "Remove" asks again ("Their records stay with them") before ending the seat; the member is mailed and has their own plan again. A member's card says whose plan it is and offers "Give up this seat", which says what happens first. Where all six seats are taken the card says so and offers no invitation. The plan card shows the pages the household can still add and, once an account has used 80% of its own part (Premium's amount), what is left of that ("your part: 6 of 30 left"); storage is the plan's over every account, the same on both sides. When one account has used its own part of the pages it is stopped there while the others go on, and when the pool's pages are used up nobody adds more; questions and translation are the plan's to use, for every account. A member adds people on the page of people up to the plan's six in all, counting every account's own person; once six are held the next is refused with the plan's words, whichever account asks. When the plan ends, members have their own plan again and keep what they made, and adding is what is held back.

Status: auto (`family`: the invitation, the seats, the allowance counted under the one who pays, the people over every account, leaving, removing, the wait, a plan that ends, deleting an account; on all four stores), `routing`; real browser (`check:app`): the card, an invitation followed by a second account and taking the seat.

### 13.2d A free link reaches its limit for the month
Each time someone opens a share link, the owner's plan counts one view and the bytes the link sent, with the bytes the owner's own devices read counted in the same pool. On a paid plan the plan card shows nothing about links, because nothing about them is limited: a link is for whoever needs to read it, a doctor abroad included, and nothing about them is shown on the plan card. On the free plan, with one live link, 20 views and 250 MB a month, the plan card shows "Share link views: 12 of 20 this month", and when the month's views or bytes are used up the link stays live but its readers see "Link unavailable: This link has reached its limit for this month. It opens again next month." until the first of the next month; the owner can still open every record, and an emergency card is never stopped. On a shared plan the counts are the plan's, for every account's links together. A question to the assistant counts as one message whatever number of steps it takes, and a document's translation counts its pages once per language: on a paid plan that includes them they have no allowance and the plan card only says what was done ("38 questions answered about your records so far", "96 pages translated so far"), so a person who needs to ask more, or to have a whole history translated for a doctor abroad, is never stopped from doing it.

Status: auto (`links`: counting, the refusal on the free plan and its month, bytes, no limit on a paid plan short of the ceiling, the pool of a shared plan, the owner's own reads; `billing`: a question and a translation counted once and never refused for want of an allowance, the hidden ceiling, a device that sends no id), `plans`; `PublicShareView` (the viewer's message at a limit).

### 13.2e The one-off allowance for an archive, as extra pages
On a **yearly** plan (a monthly plan has none) the account has, from the day the plan starts, 150 (Essential), 250 (Premium) or 500 (Family, a pool in which each account may use 250) extra pages once, for the life of the account. There is nothing to tick: when the month's pages and what has carried are used, the reading of what the person adds uses this allowance, then what a top-up or an invitation added. The account page shows one line: "Extra pages: 250 left, the one-off allowance for your archive." where all of them are that, and, where a top-up or an invitation added to them, "Extra pages: 290 left" with, under it, "250 of them are the one-off allowance for your archive that comes with the yearly plan. They are used after this month's pages." The pricing page says of the yearly plans "Includes 250 extra pages, once, to read your medical archive". The grouping check on the Upload page counts these pages in "you can add".

Status: auto (`billing`: the month's pages first, then the allowance, then none, and none on a free plan; `carry`: a yearly plan only; `family`: the pool and an account's part; `plans`: the key that is not forgotten; `reading-estimate`: the extra pages in what can be added; `public-pages`: the pricing text).

### 13.2g The account page says what is left to add, and what was done
The plan card shows only what is limited, in plain words: "You can add 28 pages this month" with, under it, "30 more every month; what you do not use is kept for up to three months" (so after an idle month 58, after two 88, never more than 90) and a thin bar; from 80% the line turns amber and says "You can add more next month, or upgrade." (on the trial, whose pages are one total: "The trial's pages do not start again. Choose a plan to add more."), the extra pages while any are left ("Extra pages: 250 left, the one-off allowance for your archive."), and storage ("Storage: 1 MB of 5 GB used"); on a shared plan the household's pages, with "your part: 6 of 30 left" when a member is near the end of their own part. On a paid plan it does not show questions, translated pages or share link traffic, because none of them is limited there; the trial shows its questions and translated pages against their totals, and the free plan its share links and their views. At the bottom of the plan card, small tiles say what Spine has done for the account in all, as things done and never against a limit: "412 pages read for you so far", "38 questions answered about your records so far" and "96 pages translated so far", only the ones that are not zero. They are the account's own, so a member of a household does not see another's, and they only grow.

Status: auto (`plan-card` for the card; `carry` for the pages kept from month to month).

### 13.2f An account reaches a hidden ceiling
Nobody who uses an archive as it is meant to be used meets one, and none is ever shown to a user: not on the account page, in a message or on the pricing page (an administrator sees and changes them on the operator's page, The service › Limits, which no other job opens, and each change asks for the password typed in the last ten minutes). An account that does (an automated or hostile one) has that one action refused with "This account has reached its fair-use limit. Contact support." (an upload that meets it waits, and says "Reading is paused on this account. This file is kept. Write to us and we will look at it." with the operator's address, and offers no plan, since none lifts it) while everything else it does goes on as before, and the same model answers at every volume; a question or translation already begun is finished. A share link past one says only "This link is not available just now. Try again later." The ceilings are monthly (the burst guard) and yearly (over the billing year of an annual subscription, otherwise the last twelve months), and a household's are counted together. The operator changes them in a file without a release, is told by mail and in the log when an account passes about 15 euros of AI cost in a month or 80% of a ceiling, and reads what each account used with `npm run cli -- usage`.

Status: auto (`fair-use`: the file and a changed value, the refusal and what still works, the monthly and yearly windows, a billing year and its renewal, a household, links, that nothing is shown, the cost counted, the alerts and the report; `dashboard`: the ceilings changed by an administrator only, within bounds, with the password asked again).

### 13.2l Reading the plans
`/pricing` opens with a headline, then a dark band that says every account starts with three months of everything free, with the trial's three totals as big numbers (100 pages of reading, 50 questions, 30 translated pages). The trial band carries the one "Start with three months free" button, and each card's own button says what that plan is for ("Stay free after the trial", "Choose Essential", "Choose Premium"), going to sign-up with the plan named (`?plan=`). A switch chooses yearly (marked "extra pages for your archive") or monthly; three cards follow, Free, Essential and Premium, with a link above them to the Family plan (where the instance sells it), each with what it is for, its price in Stripe's currency (a whole amount without cents; a yearly price with one short line, how much less it is than twelve months of the monthly price, rounded down, and a monthly price with nothing beside it), a tick for what it includes (the emergency card among it, in every plan) and a dash for what it does not, and, on a yearly plan, the one-off import as a highlighted line; Premium is the dark card and none of them says the same thing twice. Under the cards, while places are left, is the Founding offer with its price: "For the first 500 people only" with no count while fewer than a hundred are taken, "{n} of 500 taken" with a bar from a hundred taken, and "Only {n} founding places left" from a hundred left (`web/src/founding.ts`). The Family plan has a tile of its own below that, wide, with the drawing of the family's spines beside it, and the link above the cards goes to it. "What counts, and what does not" and "How paying works" (cancelling, the refund, who sells, running your own) close the page before the demo. The operator sells: the page reads "Sold by {the operator's name}" and says that Stripe handles the card and that a price includes any VAT due. Where Stripe cannot say what the prices are the page says so and shows no amount, and where the instance has no plans it says that. The page keeps the look of the front page in the light and the dark theme and does not scroll sideways at 390 px.

Status: auto (`public-pages.test.tsx`: each plan at the amount it was given, a whole amount without cents, the import only with a yearly plan, the plans the instance does not sell and the founding offer left out, no amount where Stripe could not say, the right link for a visitor and for a signed-in person); hand (2026-11-14, the built page in headless Chrome, light, dark and 390 px, with invented prices and the places left at 478, and at none).

### 13.2m The operator's page
The account page of someone who holds a job at this Spine has an "Administration" card with a link to `/admin`; nobody else sees the card (`GET /api/admin/role`). The jobs are support, billing and marketing, given on People (19.5); billing and marketing are each given to look or to change. An administrator (`SPINE_ADMIN_EMAILS`) holds all three, and the service, which is theirs alone. The server reads the jobs again at every request (`server/src/staff/jobs.ts`), and a page or a change of another job is refused.

`/admin` is outside the app: it shows no records, and the robots file keeps it out of search. Signed out, it sends to the sign-in and comes back. Someone with no job reads "This page is for the people who hold a job at Spine." and sees nothing; someone whose job waits because their two-step sign-in is off is told to turn it on. It opens on Today (13.2x). The bar names the jobs the person holds, and each job has its pages in a row under it (on a phone, in the menu):

- **Support:** Requests (19.4) and Accounts (find an account by its address or name; the accounts waiting for approval).
- **Billing:** Subscriptions, Withdrawals (13.2q), Invoices (13.2p, 13.2t), Products and prices, and Company (the seller, VAT and e-Factura: 13.2u, 13.2s). Subscriptions names a plan, who bills it and its state in words ("Granted until 17.12.2026" for a plan the operator gave).
- **Marketing:** Numbers and Targets (13.2h), Codes (13.2w) and Mail to people (the days between reminders).
- **The service:** Before you sell (13.2x), AI (section 18, and the AI budget), Limits (the hidden ceilings, 13.2f) and People (19.5).

Status: auto (`staff`: each job's pages open to that job alone, a job that waits for two-step sign-in; `billing-admin-subscriptions`: who is offered the way there, and the list of subscriptions).

### 13.2k Inviting someone
The account page has a card of its own, "Invite a friend", under the plan's card (nothing about inviting stands between the plan and its actions), and on the family plan under the seats, where it adds "This link is for someone outside your plan. A seat in your plan is given above, under “Your family’s seats”." It shows a Copy link button (it says "Copied" for two seconds), a Share button where the browser can share (a phone) and "Show the link" for the address itself, which is not printed by default, and says that when someone makes an account with it they get 10 more pages and you get 50 two weeks after they choose a plan, if they keep it, for up to five invitations ("{n} so far"). While a reward waits the card says so with its day, one line for each day ("50 pages are on their way: they arrive on 16 Dec 2026, if the plan is kept.", and 100 where two friends chose a plan on the same day); the line goes when the pages arrive or the plan is withdrawn, and it never says who. Someone who makes an account with the link has 10 extra pages on their account page; the one who invited gets nothing until two weeks after that person first buys a plan (Essential, Premium, Family or the founding one), and then 50 more, once, if the plan still stands (one withdrawn in its fourteen days gives nothing); a top-up alone, a seat in a plan someone else pays for, and a purchase after ninety days do not count, and the sixth reward of an account gives nothing. On the free plan the pages also raise the pages kept ("Pages you can keep: 60, with 10 from invitations"). A link that has been altered gives nothing and does not stop the account from being made.
Status: auto (`invitations`: the pages for the invitee, the reward given once, the five, the rewards on their way soonest first and no more than the five allow, the ninety days, deletion with either account, the pages kept; `billing`: no reward at the provider's message, the day the inviter is told and nobody else, the reward two weeks later, once, and none for a withdrawn purchase; `family`: a seat is no purchase; `plan-card`: the card of its own, its place after the seats, the sentence on a plan with seats, the rewards on their way by day).

### 13.2j Mail about using Spine
Confirming an address brings one welcome mail, in the account's language, that says to add the documents and puts nothing of the records in it. With `SPINE_NUDGE_DAYS` set, an account gets one reminder an interval ("Had an appointment lately?"), and with plans on a trial account gets one mail two weeks before its trial ends, its subject naming the day: everything added stays, the free plan goes on reading its pages a month while fewer than its kept pages are kept (the numbers are the plan's), how many pages were read, questions asked and pages translated, and the plan that fits with the reason ("You asked 5 questions: that is what Essential is for."), with a button to Plans; an account that did nothing is told the first step instead, with a button to add documents. The reminder and that mail end with an address; opening it shows a page with "Stop the emails", and after pressing it the account gets neither again, while mail about the account itself (sign-in codes, security changes) and the reminders the person set go on. A link cut short by a mail program changes nothing, and the page says so ("This link is incomplete, so nothing was changed.") with a link to the account page's switch. Opening the address alone changes nothing. The two mails also carry the headers a mail program uses for its own "Unsubscribe" (one click, RFC 8058), which stops them the same way, and the account page's "Notes from Spine" turns them off or back on. A reply to any mail goes to the operator's address.


Mail about the plan itself is not one of these notes and cannot be stopped: when a payment does not go through ("Your payment did not go through", in the plan card's words), when the plan is paused after the last retry and when it is back, on the last day of a plan its owner cancelled ("Your Essential plan ends on 13 December 2026", what follows it: the trial if it still runs, else the free plan), and the day after a trial ends with no plan bought ("Your Spine trial has ended", with what the free plan goes on doing). Each is sent once.
Status: auto (`lifecycle`, `plan-end-mail`, `billing`, `mail-i18n`).

### 13.2i Buying a top-up of pages
Where the operator sells it, the account page of an Essential, Premium or Family account that is near the end of its pages offers "Add 100 pages for …", as the plans page does. It opens Spine's checkout and then Stripe's; when Stripe's signed message arrives the account has the pages (left on the card, used after the month's, not lost with the month), and the page the person comes back to says "100 pages added.", what was paid and where the invoice is, with no renewal. The same message arriving again changes nothing. A Free account is refused.

Status: auto (`billing`, `checkout-done`).

### 13.2n Billing details before paying
The checkout shows who the invoice is made out to, with "Change", or asks first, before "Continue to payment" can be pressed: a name, the country, the city and the street, and a postal code if wanted; there is no company's tax number, since Spine is sold to people (a tax id sent all the same is dropped by the server). The name starts from the account's own person's, where they have written one, and the country from the browser's region ("it-IT" is Italy whatever language the screens are in), or from the screens' language where the browser names none and is in that language; where the two say different things (a browser in English beside screens in Romanian) nothing is chosen, and the person chooses in any case. What is missing is said under its own field ("Write the city.", "Choose a county; an address in Romania needs one."), read with the field by a screen reader, and goes when the field is changed. On a phone, where the order's sheet comes last with the button, its head stands above the form: what is bought and today's sum. One button is filled at a time: "Save and continue" while the details are asked (the payment's is outlined, with "Save the billing details first."), "Continue to payment" once they are held. The address held is written as the invoice writes it, the county by its name. **In Romania a county is required, and in Bucharest a sector too**, since e-Factura cannot be sent without one and Stripe's own page does not ask a Romanian buyer for it; nowhere else is a county asked. "Save and continue" keeps the details and goes on to the payment page, which then does not ask for an address again; the details are kept as the customer at Stripe, and Spine keeps only that customer's id. "Change billing details" on the paid plan's card opens the same form, filled in from Stripe. The invoice is made out to these details, read from the customer each time. On Stripe's payment page the buyer also ticks a box, in the language of the account, that the service starts now and that the right of withdrawal ends once it is fully provided, with the terms and the refund policy linked.

Status: auto (`billing-details`, `BillingDetailsForm`, `checkout`, `billing-stripe`, `billing-invoicing-webhook`).

### 13.2o A refund reverses the invoice
Where the operator issues the invoices, refunding a payment at Stripe makes a storno of the invoice that was made for it: a new invoice that is its exact negative, in the same series, sent to e-Factura if that is on. The plan is left alone (the account's subscription is cancelled at Stripe as before). A refund of part of a payment (a withdrawal paid back less the days used) makes a credit note of that part with Spine's own invoices: the invoice's lines scaled to what was paid back, with the minus sign, "Rambursare parțială", naming the invoice; each refund of a payment has its own, and the whole invoice is not reversed on top of its parts. With Billyou, which reverses only whole invoices, and for a payment whose invoice was not yet made, it is left for the operator with the reason. The same refund told twice makes one storno.

Status: auto (`billing-invoice-queue`, `billing-invoicing-webhook`, `billing-stripe`, `billing-invoicing-billyou`, `billing-efactura`).

### 13.2p Moving to a higher plan now
A Premium account adds a second person and is refused by its plan: a dialog opens over the page, titled with what was asked ("Add another person"), naming the plan that gives it (Family) and what that plan is, and, from Stripe, what it costs today ("€2.67 today, then €8.99 a month from 20 December"), with what today's amount is (the rest of this period on the new plan, less what is left of the old) and, for a founding member, that the founding price is left. "Change to Family" charges the card the account pays with and the plan is Family at once; the dialog is then headed with what was done ("You now have Family") and the person goes on (adding the person again succeeds). A declined card or a bank that asks sends the person to Stripe's page for the payment, and nothing changes until it is paid. The same dialog opens for another share link, approving visitors, keeping more pages, reading used up and letting someone into a profile, and from the plans page, where the plan card's "Change plan" leads: each move up the operator sells (a higher plan, or yearly from monthly) has "Change to …". An account with no subscription is offered the plan's checkout; a member of a family plan is told to ask the account that pays.

Status: auto (`plan-upgrade` the plan for a need and what is an upgrade, `billing-change` the routes, `billing-stripe` the requests to Stripe and the invoice of a change, `upgrade` what the dialog offers); screens: `npm run screens:grouping` renders the dialog (with a subscription, without, a member).

### 13.2y A payment that fails
A renewal is refused by the card. The plan card says so in amber, without "Renews on", with the day the plan stops unless the payment goes through (the period's end and seven days: until then the plan goes on, after it the paid features stop and the records stay, and they come back when it is paid). "Update payment method" opens the provider's page for the card; "Try the payment again" charges the open invoice now with the card the account has, and the card says whether it went through or was refused again (a bank that asks for a confirmation sends the person to the provider's page for it). From that day the card says "Your paid plan is paused", with "Cancel plan" beside the two buttons, also while Stripe still tries. After Stripe's last retry the subscription is paused (the operator's failed-payment setting; Spine's subscriptions are in Stripe's flexible billing mode, which pausing needs): no invoice is made for the months it is paused, the free plan's limits apply and the records stay, and paying the open invoice resumes the plan as it was. A first purchase is never given before its money arrives, including a payment by a delayed method, given when its money comes.

Status: auto (`plan-card`, `billing-stripe`, `billing-withdrawal`).

### 13.2z More people than a plan for one
Someone who leaves Family for Essential or Premium, or whose trial ends, keeps every person and their records; only adding another is refused. The account page's People card says so ("Your plan is for one person, and you keep the records of 3 people.") and gives the two ways on: change to Family ("See the Family plan"), or let a grown-up among them take their records over into an account of their own from their page.

Status: auto (`people-card`).

### 13.2aa The payment provider's own pages, in a tab of their own
"Card and payments", "Cancel plan", "Update payment method" and "Keep …" open Stripe's page in a new tab; Spine's tab stays as it was, records open. Stripe's "Return to Spine" leads to `/billing/returned`, which tells Spine's tab (it reads the plan again) and closes itself; a browser that keeps it open says "You can close this tab." and where no Spine tab answers (a browser that opened no new tab) it goes on to the account page. The password is not asked again.

Status: auto (`billing-returned`, `billing-stripe`); seen in a sandbox run (the tab closed itself, Spine's tab still open on the account page).

### 13.2q Withdrawing from a purchase
Where the operator is the seller, within fourteen days of the day the current plan was bought the plan card of a paying account has "Withdraw from this purchase" (a later plan has its own fourteen days, a renewal has none). It opens the rule, said as the refund policy, the plans page and the mail say it: no reason needed, the plan ends, and within fourteen days what was paid comes back less the days that have passed. "Withdraw and end my plan" sends it ("Keep my plan" closes the box), the plan ends at once, and the account is mailed the confirmation at once, in its language and with the day on its clock; the card then says it was withdrawn and what follows, and offers nothing twice. The operator, told by mail, opens Billing › Withdrawals on `/admin`, sees what the days not yet run are worth, and pays it back (or all of it, or another amount): the account is mailed the sum and that the credit note follows; there is no "Decline". The refund's event reverses the invoice, and its credit note does not send a second mail. A request that cannot be done at the provider stays open, with the reason, to be tried again. After the fourteen days the button is not offered. Another plan can be chosen once the money is paid back. A top-up's order says it is withdrawn from by writing to the operator.

Status: auto (`billing-withdrawal`, `billing-stripe`, `mail-i18n`).

### 13.2r The account's invoices
Where the operator issues invoices, the plan card lists the five newest of the account's invoices and credit notes, newest first, each with its number, its day, what it is for and its total with tax ("SPN-00042, 28 Nov 2026, Spine Premium, €31.20"; a credit note is named as one and its total is below nought; a document from before copies were kept shows its number and day alone) (past five, "All invoices (12)" opens `/account/invoices`, twenty to a page, each year under a heading, with Previous and Next and "1–20 of 47" between them) and a "Download" that opens its PDF (the link is asked for when pressed and is the account's own: another account's reference gives nothing). When a document is made the account is mailed once, in its language, a receipt in sentences: "Thank you for your purchase" says "You bought Spine Premium for €31.20. It renews on 28 November 2027 at €31.20." and that the invoice, by its number, is in the account; a renewal ("Your plan was renewed") and a change of plan ("Your plan is now Spine Family", with what was paid for the change) have their own subject, a top-up names no renewal, and a refund ("Your refund") says the sum paid back and names the credit note. The next payment's day and sum are the payment provider's own count; where it cannot say, the sentence is left out and the mail still goes. Each has a link to the invoices page of the account (`/account/invoices`) and nothing attached. The plan card says the same of the plan: "Renews on 28 Nov 2027 at €31.20."

Status: auto (`billing-withdrawal` for the list's rows, `invoice-list.test.tsx` and `plan-card.test.tsx` for the screen, `billing-invoicing-billyou`, `billing-invoice-queue` and `billing-own-pdf` for the mail, `mail.test.ts` for its words, `billing-stripe` and `billing` for the next payment).

### 13.2s The operator invoices through Spine's own link to ANAF
With `SPINE_INVOICING_PROVIDER=spine` and `SPINE_EFACTURA=on`, Billing › Company (`/admin/billing/company`) has an e-Factura panel: whether ANAF has authorised the application and until when, the series and the seller (ANAF's word on each invoice is on Billing › Invoices). Someone who may change billing presses "Sign in to ANAF with the certificate", signs in at ANAF with the qualified certificate, and ANAF's redirect brings the browser back to that page with a notice; a redirect with a state that was not asked for, or that was used, is refused, and the real one still works afterwards. A payment is numbered in the series once, written as the e-Factura XML, sent to ANAF as a company's invoice or a person's report, asked after once an hour for a day (then left for the operator, if ANAF has still not decided), and its signed answer kept; a refusal shows ANAF's own words and is sent again from the same data when the operator asks. A refund makes a credit note that is sent the same way; a buyer abroad is not sent. The plan card's Download opens Spine's own PDF of the invoice at a link that lasts ten minutes: English with the buyer's language beneath, Spine's mark in the header, the seller's company details, and no request to ANAF. It reads as the paper of what was paid: each address with its postal code, its county and its country by name; the plan at its list price, with the days the payment is for beneath its name; a discount as a row of its own ("Discount, code SPRING20 (20%)", the amount taken off), the two adding to what was paid; a change of plan as what was paid for it, with "Change from Spine Premium" beneath; and the mention for no VAT in Romanian for a buyer in Romania, in English for any other. `GET /api/admin/efactura/:id/anaf-pdf` gives the Ministry's drawing of the same XML, to compare.

Status: auto (`billing-efactura`, and `document.test.ts` in the ANAF package: every amount of the XML, the languages, the contents the law asks, the credit note, a second page, the addresses, a discount, a period and a change of plan; `ubl.test.ts` for the same in the XML; `billing-stripe` for what the provider tells of a payment; `billing-own-pdf` for the kept document).

### 13.2t The operator finds an invoice
On Billing › Invoices (`/admin/billing/invoices`), under what needs a look, "All invoices and credit notes" lists every document that has a number, newest first, 25 to a page: its number, date, buyer, what it is for, its total and, where Spine sends to e-Factura itself, ANAF's answer (with its words where it refused one). "PDF" opens the document as the buyer has it; one a service made before copies were kept has its number and day alone. Under it, "ZIP" downloads the signed copy ANAF gave for one it accepted (the XML with ANAF's signature, as ANAF sent it), which ANAF itself keeps for 60 days only. It is searched by number or by the buyer's name (without accents too), and narrowed to a month or to an answer of ANAF's; the month and the answer are in the address (not what is typed, which may be a name), and the checklist's "ANAF rejected 2 invoices" leads to the refused ones. A credit note names the invoice it is for and the invoice its credit notes: pressed, both are shown. It is for the billing job, since it names buyers.

Status: auto (`billing-invoice-archive` on both databases, `AdminInvoiceArchive`, `paging`).

### 13.2t2 The accountant's monthly summary
On Billing › Invoices (`/admin/billing/invoices`) is the "Monthly summary for the accountant": a period, a month (the one that has just ended is chosen) or a quarter, and two buttons, "Download the spreadsheet (CSV)" and "Download the PDF to sign". The CSV opens in a Romanian spreadsheet (semicolons, a comma for decimals, the diacritics kept, no formula run from a buyer's name) with a line for each invoice and credit note dated in the month; the PDF is the same list on landscape pages, with the totals for each currency and a line for the signature of the person who drew it up. Both carry the National Bank's rate of each invoice's own day and the total in lei, a credit note's amounts negative, and the invoice it reverses. The PDF ends with the sales and the VAT by buyer's country and rate, which the quarter's One Stop Shop declaration is made from. A period with nothing gives an empty list and says so. Anyone with the billing job may download it, to look being enough (an accountant's level); the server refuses everyone else. Docs: `docs/efactura.md`, "The month's summary for the accountant", which names the order that allows a monthly centralizer (OMFP 2634/2015, annex 1, points 10, 20 and 45).

Status: auto (`billing-journal`, `journal.test.ts` in the ANAF package, `AdminInvoiceExport.test.ts`).

### 13.2u The operator says the company is registered for VAT
On Billing › Company (`/admin/billing/company`), "VAT on invoices" asks "Is the company registered for VAT?", with neither answer marked until one is saved (and Save waits for one), and, for "Yes", the day invoices carry VAT from, a box for having joined the One Stop Shop (with Spine's own e-Factura link only), and Romania's rate. Saving needs the VAT id saved with the seller and the password typed lately; someone who may only look at billing sees the settings and cannot change them. Until "Yes" is saved an invoice carries no VAT: "Scutit de TVA conform art. 310 din Codul fiscal" for a person in Romania or in another EU country, "Neimpozabil în România" for one outside the EU. From the day chosen a person in Romania is charged 21%, one in another EU country their country's rate (with the OSS box ticked; otherwise 21%), one outside the EU none; an invoice made before the change is not changed, and a credit note carries the VAT of its invoice. Without a VAT id the invoice waits.

Status: auto (`billing-vat`, `vat.test.ts` in the ANAF package, `billing-efactura`).

### 13.2p The operator sees the invoices that stopped
These lists on `/admin` are pages of twenty-five, newest first (subscriptions, withdrawal requests, e-Factura documents, the invoices that stopped; the accounts waiting for approval are oldest first), with "1–25 of 312" and Previous and Next under it; the pages replace each other, so a list never makes the page longer, and the page is kept in the address (`?page=3`). The server never sends more than a hundred rows (`routes/paging.ts`), and the oldest row is as reachable as the newest.

Where the operator issues invoices, Billing › Invoices says how many are done and how many wait, and lists each invoice that stopped, by its reference with the reason in the service's own words, how often it was tried and when. Someone who may change billing presses "Try again" (it goes back to where it had got to and is tried at the next pass) or "Mark as done by hand" (the operator made it, or mended it, in the service); someone who may only look sees the page and can change nothing. The same is `npm run cli -- invoices`, with `retry` and `settle`. The operator is also mailed (`SPINE_ALERT_EMAIL`) when one stops, and when sales to consumers in other EU countries reach 70%, 90% and 100% of the yearly 10,000 EUR threshold, which the page shows too.

Status: auto (`billing-invoicing-admin`, `billing-invoicing-operator`; `paging` and `Pager` for the lists).

### 13.2h The operator looks at the numbers
Marketing › Numbers (`/admin/marketing/numbers`) says, in counts and never of a person, how many signed up, started a checkout and paid today, in seven and in thirty days, where the sign-ups came from, how many accounts there are and on which plans, the founding places taken, how far accounts got (read pages, imported, asked a question, translated), by week of sign-up, what the AI cost this month by plan, by kind of work and against the monthly budget, and where people met a limit. Each target and alert has a word and an icon, never colour alone: "On track", "Watch", "Needs a look", or, with less than a week of data, a neutral "Too early". A target for the 30 days is measured against the days that have passed (300 sign-ups in 30 days is 100 by day 10), so red means behind.

The targets are changed on Marketing › Targets, the days between reminders on Marketing › Mail to people, and the AI budget and the alert for one account on The service › AI. Each setting says whether it is set here, from the environment or the default, and "Reset" puts it back; a number out of bounds is refused with what is allowed. Marketing's are changed by someone who may change marketing and read by someone who may look; the AI's are the administrator's alone. With a monthly budget set, the operator is told by mail when the month's estimated AI cost reaches half, four fifths and all of it, once each.

Status: auto (`dashboard`: who may read, the counts, the states of a target, the settings and their bounds, the budget's mails; `staff`: which settings each job reads).

### 13.2v A code at checkout
On the checkout, "Code" takes a code (in any case). It is checked at once: one that applies shows what it gives ("SPRING30: 30% off the first payment", or for some months, or for as long as the plan runs) and the order takes it off, with what the next payment will be; one that does not says why, beside the field (no such code, no longer valid, expired, used as many times as it may be, not for this purchase, or for a first purchase while the account has paid before), and the price stays. A code of 100% gives the first period free on Stripe's page, where a card is still asked for, and the plan renews at its price unless cancelled; one of 100% for as long as the plan runs (for family, or people who test) asks for no card, since nothing is ever charged (one for a single plan below Family still does: a move to a higher plan is charged). Nothing paid is no invoice, and a code turned off stays with those who have used it; such a free code can also be ended for them on the admin page's Codes ("End it for everyone using it"): their plan stops at once and they go to the free plan with their records. Stripe applies the code to what it charges; the invoices are for what was paid, a renewal's discount included.

Status: auto (`billing-codes`: the order with a code, every reason a code is refused, the preview and the checkout passing a checked code, what is asked of Stripe; `billing-stripe`: a discounted renewal invoiced for what was paid; `check:buy-flow`, against the sandbox).

### 13.2x What waits for the operator, and the steps before selling
`/admin` opens on Today. Under the name of each job the person holds is what waits for them, each in a sentence with its number and, where a page deals with it, "Open"; a job with nothing says "Nothing waits." The bar shows the number waiting beside each job's name.

- **Support:** the people waiting for an answer and since when, and the accounts waiting for approval.
- **Billing:** prices at Stripe missing or different from the catalog, invoices that stopped, invoices ANAF rejected in the last 30 days, an e-Factura authorisation ending within 30 days, withdrawal requests, the year's turnover at 70% or more of the VAT ceiling, and EU consumer sales at 70% or more of the threshold.
- **The service:** model prices on the providers' pages that differ from the ones in use, accounts above the AI cost alert, 80% or more of the month's AI budget, a deployment setting that is wrong, a check that could not be made (with why; the others are still shown), and how many of the steps before selling are done, while one is left.
- **Marketing:** the sign-ups of today and of the last seven days.

The service › Before you sell (`/admin/service/setup`) numbers the setup steps and ticks each from what its own page keeps: the seller saved, the VAT status said either way, e-Factura authorised (with Spine's own link), the plans priced and published, the live Stripe key, a mail service, and the relay's model answering. The two that are the deployment's say what to set instead of a link, and the page says so when every step is done. The prices at Stripe, the model's answer and the turnover are asked at most every ten minutes, and again at once after a publish, a model chosen or the VAT saved; an answer that something is not right is asked again after seconds, and a model slow to answer is shown as being asked while the rest of the list is there. The list is read again on every page opened, so a step done on one page is ticked on the next. `GET /api/admin/checklist` gives ids and numbers; the words are the page's.

Status: auto (`admin-checklist`, `AdminChecklist`).

### 13.2w The operator makes codes
On Marketing › Codes (`/admin/marketing/codes`) an administrator makes a code (someone with the marketing job sees the list and changes nothing): its words, a percentage, for how long (the first payment, a number of months, or as long as the plan runs), which of the things sold it is for (none ticked: all), until which day, at most how many uses, and whether only for an account's first purchase (on by default). It is made at Stripe (a coupon, and the promotion code people type). The list shows each code with what it is for, how often it was used of how many, until when, and whether it is on, used up, ended or off; a code is turned off, never deleted, and words of a code that is on cannot be made again.

Status: auto (`admin-codes`, `AdminCodes`; `check:buy-flow` makes one at the sandbox from the page and turns it off).

### 13.3 Hear when it opens
While accounts cannot be made, the front page can ask for an address and says what it is kept for. The operator reads the list with `waitlist` and writes once.

Status: auto (`growth`).

### 13.4 A doctor reads a shared page
The page opens on an overview: "Records of {name}" (where the owner left their name on), "Shared {date} · Open until {date}", the note under "Why this was shared", what the patient takes now, their allergies and conditions under "Written by the patient on {date}" (only where the owner ticked it), and "{n} documents, 2025–2026". Nothing in it is taken from the documents or says anything clinical. Beneath it a search box filters the documents on the device by title, summary, notes, provider and type, as written and as translated, with nothing sent; the type filter is beside it. In German a tag the app made ("Cardiology") is "Kardiologie", a tag the owner or the model wrote ("lungs") and an episode's title are translated as terms of the shared documents only (`GET /api/share/:link/terms`, kept by their text like a specialty, asked of the model in the background and shown in the original until ready), and an episode whose title could not be translated is shown as "Episode" with its provider and dates, the language control shows "Deutsch" and not a cut-off "Deutsch (Ger", and there is no "Similar documents" block, only the connections the owner confirmed. The footer says "This link is open until {date}."

The footer of a shared page links to Spine's front page and to a page for doctors; a sign-up that follows is counted as coming from a shared page or a doctor, a number a day and never who.

Status: auto (`PublicShareView` and `share-overview` for the page and its overview, `share-prepare` and `translation` for the terms in the reader's language, `growth` for the sign-up counted).

### 13.4b A doctor reads in a language the link was not prepared in, and it is kept

A doctor opens a link the owner made in Romanian and picks German. The page translates the document as he waits, as it always did, and keeps what it made for the link: each call to the model is sealed with the link's key and sent with the relay's receipt (the relay's signature over what was asked and what it answered). He, or the next person with the link, opens it again tomorrow: the page reads what was kept, checks each piece against its own copy of the text and the receipt, and shows the German at once, with no call to the model. When the owner's device is next open, it takes the same translations into her records, checked against her own text, so a German reader of anything she shares later costs nothing for those documents either. A piece whose text changed since, made for another link, by another model, or with words the relay did not give, is not kept: that part is translated again. Without the relay's key (`SPINE_RELAY_RECEIPT_KEY`, `SPINE_RECEIPT_KEYS`), nothing is kept and everything else is as before.

Status: auto (`kept-translations`, `shared-kept-routes`, `relay-receipt`, `receipt`); with the real model, `kept-translation.it.ts`.

---

## 14. The emergency card

### 14.1 Write the card and turn it on
The form starts from the records, never silently: "Fill from my records" lists the medicines on prescriptions of the last twelve months (a drug with its dose and frequency, newest first, once each) and the titles the owner gave to confirmed episodes, each unticked and not already on the card, and "Add the ticked ones" puts them in the lists below, where they can be changed like anything typed (`web/src/emergency-fill.ts`). The blood type is a choice (A, B, AB, 0, each + or −, or not known), not free text. Before "Turn the card on" a preview shows what anyone who opens it will read, with the details the owner chose to put on it and none they did not. "A second language" lets the owner make the same card in another (any of the languages documents are translated into, Italian, Spanish or Greek as well as the four of the screens): they choose the language and press "Translate the card" (the card is saved, then its allergies, conditions, medicines and notes are translated once in one short call, names and phone numbers not), read and correct the result, and save it as their own words (`POST /api/emergency/translate`, `card.second`). The public card shows first the half in its reader's language where the card has one, else the card as written, each half under its own language's headings, which are fixed (`CARD_LABELS`, four words for every language, written once), named ("In Romanian (Română)", "In English, as written") and with its own notes, then the contacts and the identification once; a second language written right to left is set right to left. The card says "Checked by its owner on {date}" (the day it was last saved or said to be still right; the card that is on is sent again when it is), the age beside a whole birth date, and its allergies in the paper's red; the paper and the code that works with no signal carry the date too. "On your phone's lock screen" gives the steps for the phone's own emergency page (an iPhone's Medical ID shown when locked, Android's medical information), which a helper can open on a locked phone, with "Copy the card's text" to paste there; and a picture for the lock screen made on the device at the screen's size, the name always on it and the lines the owner ticks (the allergies, the first contact and the code that opens the card to begin with; medicines, conditions and blood type to add), with the steps to set it as wallpaper. Nothing is sent, and no Apple or Google account is involved. The page says when the picture is older than the card's last change. The printed card is fitted by what is drawn, whole lines only: the front holds the name, born and blood, the allergies (in red), the medicines, the conditions and whom to call, the words wrapping around the 20 mm code that opens the card under "Full card" in its top corner. A card in one language continues on the back: what the front cannot hold goes there the least urgent first (the notes, the ID, the ends of the longer lists; never the last allergy or the contact), and the front says "Continues on the back" with an arrow. A card in two languages is one language a side, nothing mixed: the front the first, the back the second under its own name ("Română"), and the front says "On the back: Română". Every word of a side is that side's language: the front's headings, "Emergency card", "Born", "Full card" and its counts in the language the card was written in, never the screens' beside the card's. "Language of the card", beside the blood type, says which: one of the four the screens are written in (every word the card prints exists in those), starting from the account's, and kept with the card when it is saved; a card saved before it had one is drawn in the account's until it is saved again. Choosing as the card's language the one its second language was in drops the second. A face that is still full takes a smaller type, then leaves lines out in the same order, the allergies last, and says so on it: "3 more lines: scan the code" (`card-fit.ts`). A card that is not online prints the code that holds the whole card on the back, at 30 mm. The code that works with no signal carries the second language after everything urgent of the first, and what of it does not fit the code is counted, never the first language cut. With translation off the owner writes it themselves.

The owner opens Share, then "Your emergency card", writes what someone helping them must know (nothing is taken from the documents), saves, and turns it on. The page says, before it does, that anyone with the address or the code reads the card without asking, that they are told when it is opened, and that a card already seen may have been copied. A code and an address appear; printing is one click. An edit is sent again under the same address, so a printed code keeps working.

- Official numbers (national identification, health insurance, a card number, organ donor, or one of their own) can be kept with the card and are **off it unless ticked**; the page says that anyone who reads the card reads what is ticked. A detail that is off is not in the sealed card, the offline code or the printed copy.
- The card prints at the size of a bank card, 85.6 × 54 mm, landscape: the front holds what is written, each value beside a small label of its own, allergies in red, with the mark and the code that opens the card under "Full card". A card in one language continues on the back in whole rows, never part of a list (the notes, the ID, then the longer of the medicines and the conditions, then the other; the allergies and whom to call stay on the front), and the front says "Continues on the back"; a card in two languages is one language a side. A side still full takes a smaller type, then leaves its least urgent lines out and counts them on the card ("3 more lines: scan the code"), and the card's page says beside the print buttons what will be left out, row by row and of which language ("The printed card leaves out 13 lines on its side in English: Medications (8), …"), before anything is printed. "PDF to print at home (A4)" makes one page with the card to cut out, its front and back joined along a long edge and the back upside down so it reads once folded, two lines on how, and a line that measures 5 cm to check the printer kept the size. "PDF for a print shop" makes each side alone on a page of exactly the card's size, with no lines, for a shop that makes plastic cards. Both are made on the device (`web/src/card-pdf.ts`), so they are the same in every browser.
- The page that turns it on says when the card was last checked, and turning on an empty card is refused in words.
- It is on every plan, and does not count as a share link.
- Turning it off deletes the sealed copy; the old address says the card is not available. Turning it on again gives a new address.

Status: auto (`emergency` in core and server, `CardView`, `PrintCard` (each side one language), `emergency-language`, `plans`, `keys`); real browser (`check:app`: the card's QR codes read back, a lost code replaced, each side the size of a bank card with what is written inside it, the PDF for home one A4 page, the print shop's two pages of exactly that size, the code drawn on the card read back, the mark on the front). (One card for each person the account keeps records for, at most ten.)

### 14.1b "Me": the account holder's own person
A new account's first person is the account holder's own ("Me"). One person per account is: it can be renamed and not deleted (its page says "This is you" where others have "Delete"), and its name is the account's, which the app sends to the server when it is saved (`PUT /api/account/name`), never another person's. The family plan shows its members and its payer by that name beside the address, and an invitation to someone's records names the sender from it. An account from before is marked at once when it keeps one person still named "Me"; otherwise the people page asks once "Which of these is you?", with "Not on the list? Add yourself" for someone who keeps only others' records (a parent who keeps a child's), whose own person then stays empty. The person opened last opens at the next sign-in on that device, as before.

Status: auto (`account-name`, `family`, `profiles-remove`, `self-question`).

### 14.1a The profile: whose name and birth date the card carries
A person's name and birth date are written once, in their profile. The account's first records are called "Me", which is no name: the first step of Get started, "Set up your profile", opens the Profile page, which has three parts and one save. About shows the name and birth date, with "Change" leading to the person's page under People, the one place they are changed (by the account that keeps the records), and holds the blood type; Health now holds allergies, medicines, conditions and notes, which the card shows and a share link can include; Emergency card holds the contacts, official numbers and a second language, and below it the card's switch. The card takes the name and birth date from the profile; changing them on the person's page shows the name in the top bar at once and sends a card that is on again. A card written before this has its own name and birth date put into an empty profile on its next save. A card with nothing written but the profile's name is still empty and is not turned on. A new share link's name starts from the same, with a line to the profile where there is none. People are listed in the order they were made, so the first row of the people page stays the account's own records. Billing details are separate: they are a payer's.

Status: auto (`emergency` in core and server, `GuideTip`, `share-overview`, `vault.e2e`); real browser (`check:app`: the profile saved with the card, the people listed in order, an invitation made for the right person).

### 14.2 Someone scans it
A person with a phone scans the code and sees the card in their language (the labels; the owner's words stay as written), with the owner's phone numbers as links, a line that the owner wrote it and it should be checked, and a short note on what Spine is with a link to it. No account, no question. The owner is mailed the first time in fifteen minutes and sees the time and country in the card's list.

Status: auto (`emergency`).

### 14.2b A year on, and a lost card
A card that is on and has not been saved or checked for a year shows a notice at the top of its page ("It has been over a year since this card was checked"), and the owner is mailed once, without a word about what is on it. Saving the card or "It is still right" starts the year over; the page says when it was last checked. Nothing is turned off by age.

If the printed card is lost, "Make a new code" turns the old address off at once and makes a new one to print. The code that holds the card itself cannot be replaced, and the page says so where it is offered.

Status: auto (`emergency`: the prompt, the yearly mail and its limits, the replacement and its failures); real browser: the new code (`check:app`); the year passing: tested with dates, not waited for.

### 14.3 The code with no signal
An optional second code holds the card as plain text (the most urgent first). The page says anyone who sees it reads the card and that it cannot be turned off or counted, and says how many items did not fit.

Status: auto (`emergency` in core: the text and its limit).

---

## 15. Records for more than one person

### 15.1 Keep a child's or a parent's records apart
The top bar always says whose records are open, on every screen size; its menu lists the people the account keeps records for or was let into, opens another, and leads to "Add or manage people". The account page leads there too ("See and add people"). That page lists the people, one line each saying who else can open their records ("Only you can open these", "andrei@example.com can also open these", "Kept by ioana@example.com, you can read them"), with one "Add a person" button and a "Have a code from someone?" link; a person's row opens their own page (`/people/:id`), which holds opening their records, who else can open them and letting someone in, their name and birth date, and deleting them (or, for records someone else keeps, leaving them and, at eighteen, taking them over). Adding one starts empty records with a key of their own; opening one saves the current person and shows the other's records, with no password asked again. Each has their own documents, search, share links and emergency card; nothing of one person shows in another's screens.

- A plan with room for one person says so and points to the account page; the trial has room for six. The family plan has room for six in all, counted over every account that holds a seat in it (each account's own person included): when they are all taken, adding another is refused for whichever account asks, with the plan's words, and removing a person frees a place for any of them. A person already made stays when a plan ends.
- If something could not be saved, opening another person asks first.

Status: auto (`billing`, `crypto`); real browser (`check:app`: add a person, the list's line for them, their page, their records start empty, the menu in the top bar lists both and leads to the page of people, back to the first).

### 15.2 Let someone else in
On each of the account's own people's pages, "Who else can open" lists who is let in, by the name the owner gave them with their address under it, and "Let someone in" asks their name ("As you call them. They see it in the invitation.") and what they may do ("Read the records", chosen first; "Read and change them"; from sixteen "Keep them as their own"), then makes an invitation: a link to send ("Send the link" where the device can share, "Copy the link"), not printed, and behind "Or read them a code" the same code in groups of four, with when it ends and that the one invited will read a short code back. The code works once, for a week; Spine does not keep it. The other person follows the link and signs in or makes an account; nothing opens on its own, but the first page after signing in is the invitation, at the top of the page of people (on any other page a note says it waits and leads to it): it says who it is from and what it allows, with Accept and Decline. Accepting opens the person's records, and a message says whose they are and that the menu in the top bar switches between people. A code given by voice is typed under "Join with a code", which shows the same invitation. What they add is in the owner's vault and the owner sees it.

- The link (`/invite#<code>`) says, before any sign-in, who invites and to whose records, from the names sealed in the invitation ("Jane Example invites you to read Matei Exemplu's records. You will not be able to change them."); the card that offers it after signing in says the same, with the owner's address. The code waits through signing in, making an account and confirming the address (whose link opens a new tab), in that browser, for a day. The code is not shown. A code typed wrong is said under its field ("The code is not right. Check each character."); a used, cancelled or expired one says it cannot be used; Decline forgets it. The owner can cancel an invitation that is waiting, and pause or resume access.
- Someone let in as a reader sees the owner's records and nothing else of the owner's. A line under the top bar says whose records they read and who keeps them. They are offered nothing that changes the records: no Upload, Review, Share or Profile in the menu, no Review or Read again on a document, no rename or remove in the Library. Their device sends nothing to the vault (which would refuse it), so the page never says changes are not saved, and a change asked of the device's routes another way is refused with one sentence.
- After accepting, the person's page shows a short code made from their key, to read to the owner; every page of the owner's says someone is waiting to compare a code, and the list of people says it at its top, each leading to the person's page, which shows the code that key makes beside their address; nothing starts until the owner has asked for theirs and said it is the same ("It is the same", or "It is not the same", which ends it). The owner's list refreshes by itself, and the person's page opens the records when the owner has confirmed. A person invited by an older version, or whose binding a server took away, is not let in at all: they are invited again. Then the person is in the list, "Kept by" the owner and with what they may do. Accepting opens other records, and the page is drawn again, so the message is kept for the tab for a minute and shown by the new page.
- "End access" asks first, in place, naming the person and saying what it costs; then ending it (password asked again where the sign-in is not recent) gives the records a new key and signs the owner out of their other devices; the person let in stops reaching them at once, and what they already read stays with them. "Pause" acts at once and loses nothing. Leaving is the person's own call. An invitation starts from "Read the records".

Status: auto (`delegation`, `vault.e2e`: the crypto, the server, the preview, the lock-out and cancelling an invitation that waits); real browser (`check:app`): the code and the cancelling, then a second account following the link, signing in, the note that an invitation waits and nothing opened on its own, the invitation naming the owner and the role with no code shown, accepting as a reader, the message that it worked, the owner's records open, the reader's line, no Upload, Share or Remove tag offered and no unsaved notice, and the same code refused a second time; `persist` (a reader's records send nothing) and `read-only` (what a reader's routes allow).

### 15.2b Correct a name or a birth date
On a person's page, "Change" beside "Name and birth date" changes the name and, for a child, the birth date (a real date, year-month-day). The ages the page shows, the offer of an account of their own from sixteen and the note at eighteen follow the corrected date. A guardian let in cannot edit.

Status: auto (`vault.e2e`); real browser (`check:app`).

### 15.3 A child, a co-guardian, a teenager
"This is a child I look after" asks for a birth date (year-month-day, a real day) and keeps it sealed with the child's records; the list shows "child, 9 years old". The other parent is let in as someone who can change the records. From sixteen the child can be let in as themselves ("Keep them as their own: these are their records"): the child makes or uses an account, accepts the invitation ("invites you into your own records"), and sees their own records, listed as "Your own records, kept by" the guardian, which they can change; the empty records a new account starts with are removed then, if nothing was uploaded to them, so the person is not listed twice; below sixteen that choice is not offered, and says why. Only one account can be the person themselves.

- Nothing is hidden from a guardian before eighteen (a question for the lawyer, CR-FAM-03); a teenager sees what the guardian sees.

Status: auto (`family`, `delegation`); real browser: a child with a birth date, refused without a real one (`check:app`).

### 15.4 Becoming eighteen
A child's profile with a birth date shows a note to the guardian once the child is eighteen: the records should be theirs, and the way is to let them in as themselves. The young adult, who has joined with the code, sees "You are 18: these records can be yours", reads what taking them over does, and confirms ("Yes, they are mine now", or "Not now", which leaves everything as it was); their password is asked again. The records are moved into their own account under a new key and are simply theirs (no longer "kept by" anyone; empty records the account started with are removed, as when joining), and the former owner is listed under them as paused, to be resumed or ended, while everyone else who looked after them loses access and is invited again by the young adult, if they want them to have it: nothing else can tell their key from a stranger's. The former owner's account no longer has the records until let back in, and is mailed; a device of theirs that had them open notices within a minute, opens the account's own records instead, and says why, in a line at the top that goes by itself once they have looked at People (a pause or an end is said until dismissed). Once let back in, the former owner finds them listed as shared by the young adult. A share link the former owner made stays theirs, and **an emergency card published before the promotion becomes the new owner's**: the printed code keeps working and the new owner can replace it or turn it off.

- It cannot be undone, and only the young adult can do it, not a guardian. Nothing is refused for what a plan holds.
- The records open under the young adult's account with that account's own count of changes, which starts lower than the former owner's: it is not taken for an earlier state, and no warning of one is shown (S-43).

Status: auto (`delegation`, `vault.e2e`: three accounts, the move (and the new account's lower count), the new key, the other guardian's access ending, the former owner paused and let back in with real keys; `persist`: a device notices a person removed); real browser (`check:app`): a child of eighteen invited as themselves, a new account accepting, the empty records gone, the take-over with no warning of an earlier state, the former owner listed as paused, the former owner's device letting go of the records it had open and saying why, and the former owner let back in and seeing them as shared by the young adult.

### 15.5 The account that looks after a child is deleted
The person who keeps a child's records deletes their account (the password again, and the address typed out). Everything goes with it, as for any account: its records, its files, and the access it gave. A co-guardian or a teenager who was let in loses the child from their list at once and can open nothing; an invitation still waiting opens nothing. What they already read stays with them.

- The delete screen says it: "If you have let other people into the records of someone you look after, they lose access to them when this account is deleted."
- The only way records pass from one account to another is the young adult taking them over at eighteen (scenario 15.4). A co-guardian cannot keep them once the owner has deleted the account.
- The accounts that were let in are not deleted; they only lose what was shared into them.
- An account that pays for a shared plan is told too: "If other accounts hold a seat in your plan, their seats end when this account is deleted." They are not deleted either: each has a plan of its own again and keeps what it made (scenario 13.2c).

Status: auto (`delegation`: a co-guardian and a waiting invitation, through the route that deletes an account; `family`: the seats of a deleted member and of a deleted payer); real browser (`check:app`: the sentence on the delete screen, and the one a payer of a shared plan sees).

### 15.6 A child turns eighteen without an account of their own
The child's page, as the guardian sees it, says "{name} is now 18, and these records should be theirs. Let them in as themselves, below." Nothing else changes: the guardian keeps the records and can go on changing them, the choice "Keep them as their own: these are their records" is there (it is offered from sixteen), and what happens next is scenario 15.4 once the young adult has joined. Until they join, nothing moves and nobody is asked.

Status: auto (`family`: the age rule).

### 15.7 A child who is not sixteen yet
On the child's page, under "Let someone in", "Keep them as their own: these are their records" is not among the choices, and a line says "A child can have an account of their own from sixteen, with a guardian's consent." A child with no birth date counts as under sixteen. Guardians and readers can be let in meanwhile.

Status: auto (`family`: the rule at sixteen, and for a missing date).

### 15.8 Sharing a child's records with a doctor
With the child open, Share links makes a link of the child's documents, as for anyone; the child's emergency card is written and published from the same place. Each person has links and a card of their own, so the child's are separate from the guardian's. A link or a card made by a co-guardian who was let in belongs to that guardian's account, not the owner's: the owner's other devices cannot refresh it, and it ends if that guardian's account does. The owner sees it among the person's links and can end it, and it ends with that guardian's access (ended, left, the person taking their records over at eighteen, or the account deleted); a pause leaves it. Someone let in only to read makes no link. A link whose end the server did not take says so, where it was shown as ended.

Status: SECURITY.md **M-49** states it; auto for the parts that run on the server (`delegation`: a guardian's link ended by the owner and the rest with the access, not by a stranger; `emergency`).

### 15.9 One of two guardians is let out
The owner ends one guardian's access. The profile gets a new key, the guardian who stays is handed it with nothing to do and goes on reading and writing, and the one let out can open nothing, with the old key or the new. What the guardian let out already read stays with them. The owner is signed out of their other devices when the key changes.

Status: auto (`delegation`: the grants that remain; `vault.e2e`: two guardians, with real keys, the new key and the old one failing to open anything).

---

## 16. Follow-up reminders

### 16.1 A document says to come back
When a document says, in so many words, to come back or repeat something ("control peste 3 luni", "repeat in March 2027"), reading it proposes a reminder, and "Reminders" in the More menu shows it under "To confirm": the words as the document has them (editable), a date worked out from the document's date (editable), and the document it comes from. Nothing is inferred: a recommendation with no time given, a guideline, a result proposes nothing, and a date already behind the person is not proposed. "Set the reminder" confirms it with the words and date as they are then; "Not needed" dismisses it for good, even if the document is read again; a document read again proposes nothing twice. A confirmed reminder is under "Coming up" with "Mark done" and "Delete"; done ones are kept below, and a document's deletion takes its reminders with it. Every plan has them, the free plan too.

Status: auto (`reminders`: proposing, the dates, confirming, refusing what is not a date or words, deletion with the document; `continuation`: the reading of a follow-up and a reading that leaves it out); real browser (`check:app`: a document that says to come back is proposed, confirmed, marked done, and the server is told).

### 16.1b A folder of old letters
A first upload is a folder from the past: its letters' "see your family doctor in ten days" is long behind. Such a follow-up is not proposed as a reminder; Reminders lists it under "What your documents asked for" (the words, the document, its date, "passed" and the day), the first five and "Show n more", with "Remind me on a day…" making it an ordinary reminder for a day the person picks. Nothing of a passed one is told to the server until then.

Status: auto (`reminders`: kept as passed, never told, set for a picked day).

### 16.2 The day it is due
On the day, the owner is mailed "A reminder is due" (several on one day: "3 reminders are due") with "Sign in to see it. This message does not say what it is about.", once for the day and never with a word of what for. Whoever looks after the person, a guardian or the person themselves with an account of their own, is mailed too; someone who can only read is not, and neither is an account that is no longer let in. A reminder moved to another day is mailed on the new one, and one told again with the same date is not mailed again. If the mail cannot be sent it is tried again at the next hour; where the instance has no mailer nothing is sent and nothing is lost. A profile taken over at eighteen takes its reminders to the person, and the old owner is not mailed about them.

Status: auto (`reminder-dates`: the day and not before, once, a moved date, a failed mail and none at all, a guardian and a viewer, and the account that owns the dates; `delegation`: the take-over at eighteen).

### 16.3 What the server is told
For each confirmed reminder whose document is still there, the server is told an id, a day and which person it is of, and never the words; a change, a done or a deleted reminder, a document set aside or deleted, all reach it within half a minute, and at most 500 reminders are kept for an account.

Status: auto (`reminders`: what is told and when, a host that fails, none where there is no host; `reminder-dates`: replacing a profile's dates and the limit).

## 17. The account's language

### 17.1 Choosing it
At sign-up the account takes the language the page was in; the language switcher in the top bar, or the "Language" card on the Account page, changes it, and the change is kept on the account. Signed in on another device, the screens start in it, whatever that browser remembered. A language the screens are not written in (Italian, say) is a fine choice: the screens and the mail are in English, and documents are translated into it. A switcher on a share link's page does not change the account, even for the owner looking at their own link.

Status: auto (`account-language`: unset by default, chosen, kept and cleared, refused when it is not a language, taken at sign-up and ignored when it is not one; `LanguageSwitcher`: the app keeps a choice on the account except on a share link's page and takes the account's language at load).

### 17.2 Mail in the account's language
Every message the server sends to an account (the confirmation of the address, a reset link, the approval, a new sign-in, a change of a security setting, a card opened, a share waiting for approval, a reminder due, and the mail about using Spine: a welcome, a reminder to add documents and the summary before a trial ends) is written in the account's language when the mail is written in it: Romanian, French and German, and English for the rest. The confirmation of an address is in the page's language, because the account has no other yet. The words of every language are checked to be there and to carry the same values as the English. Where the account has a name (its "Me"), every mail opens "Hello Ana," ("Bună, Ana,"), and another account is named by its name and its address ("Mihai Ionescu (mihai@example.com) accepted your invitation"), or its address alone where it has no name. An account deleted by its owner, or by the operator (`delete-user`), gets a last mail, "Your Spine account was deleted", with whom to write to if it was not asked for.

Status: auto (`mail-i18n`: every message in every language, none missing, the forms of a plural, English for an account whose language mail is not written in; `account-language`: a reset link in German, a confirmation in Romanian).

### 17.3 The first share link starts in it
The language of a new share link, which the reader's page opens in unless they chose one there, starts as the newest link's or, for the first link, the account's; the owner can leave it unset for the reader to choose. A document the owner opens is translated into the language the screens are in, which is the account's.

Status: auto (`LanguageSwitcher`: the form starts in the newest link's language, else the account's).

## 18. The operator's AI page

### 18.1 Choosing the model of a provider
On The service › AI (`/admin/service/ai`, administrators only) the provider the relay runs (Google Vertex AI here) shows the model it answers with, whether that is the environment's or one chosen here, and a field to change it, with suggestions; another provider is not shown, since a model kept for it would change nothing until the deployment changed the provider. After a save the page says it is switching to the new model until the relay has taken it up (it reads the choice every half minute), and asks again by itself meanwhile. "Check and save" asks the relay whether the provider is configured (its key, project, region and endpoint, in the adapter's own words) and answers for that model with one small call; only then is the model saved, and it applies within half a minute, with no release. If the provider is not configured, or refuses the model, the page says what is missing and nothing changes; if the relay cannot be asked, nothing is saved. "Use the environment's" goes back. Which provider the relay calls is the deployment's, not this page's. People are not offered a choice of model anywhere: "Read again" has no model picker.

Status: auto (`check:admin-ai`, in a browser against the real relay and provider: only the relay's provider shown, an unknown model refused, "Switching" after a save until the relay takes it up, the environment's model and gemini-3.7-flash checked and saved at the EU endpoint, run by the relay within half a minute; `admin-ai`: for an administrator only, saved once the relay says yes, not saved when the provider is not configured, refuses the model or the relay does not answer, cleared; `ai-provider`: the relay answers the operator's pass only, the provider's environment problems in its own words, a refusal without the provider's words, the chosen model standing for the environment's default; `AdminAi`: the page drawn).

### 18.2 What a model costs
The same page lists what each model in use costs, in euros for a million tokens in and out: the cost estimate, and so the hidden euro ceilings, are counted from these. The providers' public price pages are read every day and on "Fetch prices now" (Anthropic's table; Google's page, whose non-global column applies and whose dated rows are taken for today). What a page names is only proposed, beside the price in use and the dollars and the rate it was made from; an administrator applies one. The operator is told by mail once when a page names a price that differs from the one in use. A page that cannot be read says so. Where a page changed shape and the parser finds nothing, the relay's model reads the part of the page that names the model, and its price is proposed, marked "read by the model", only where both numbers are on the page there; otherwise the page says the model's numbers were not on the page and nothing is proposed. A model's own price can be set by hand and forgotten.

Status: auto (`price-fetch`: both pages' layouts, the row in force on a day, the non-global price, a changed page gives nothing, models matched by id with or without a version's date, the excerpt and the check of a number on the page; `price-reader`: what the model is asked and what of its answer is taken; `admin-ai`: a changed page read by the model and proposed, a number not on the page dropped; `admin-ai`: read, shown beside the price in use, applied one at a time, nothing applied by reading, the daily pass tells once, set by hand within bounds; `AdminAi`: proposals and buttons drawn).

## 19. Asking a person for help, and answering

### 19.1 The assistant helps on every plan
On the free plan, and on an empty archive, a question about using Spine is answered from the help texts and the screen's own words, with no record read (the relay's `help` task, held to a hidden ceiling of its own that never stops a document being read). A question about the documents there is answered with the plans one press away. Past the ceiling the panel says the assistant rests until the month turns, with "Write to a person"; every other refusal (the day's count, a used total, the fair-use stop, a model that does not answer) is said in its own words with the same button. Asked for a person, or told an answer did not help, the assistant offers the button and sends nothing.

Status: auto (`fair-use`: help admitted on the free plan, resting past its own ceiling while reading goes on, the month turning; `llm`: the tasks' budgets; `i18n-coverage`: every sentence in four languages).

### 19.2 Writing to a person
"Write to a person", under the assistant's field on every page, opens a form with the last question in it, says what goes with it and shows all of it on a press; Send seals it on the device. The request is a row of the list of conversations, named by what was asked, with the vertebra; while it waits it shows the short spine with when a person reads it, worked out from the hours of everyone who answers. An answer comes as a card signed with a first name, the chat's button counts it, and a mail says only that an answer waits.

Status: auto (`support-store`, on both engines; `support`: one open request, the person's own only, the answer mailed with no word of it, twenty a day; `crypto/support`: opened by the person's devices and the desk and by no other account, a moved or relabelled message refused; `staff-hours`: the next reader across zones and a clock change).

### 19.3 Deleting a request
Its bin in the list asks in the app's red panel, says it is for both sides and that nobody can look back at it, and removes it at once; the desk no longer has it, and the operator's log keeps one line that a conversation existed.

Status: auto (`support`: removed for both sides, the log's line with no word of it, another account cannot delete it).

### 19.4 The desk
The people with the support job open Support › Requests: who waits, oldest first, one person's whole thread opened with the support key on their device, a reply drafted from the conversation, what came with it, the account's facts and the help texts, the answerer's own assistant at the right, Send, and closing that asks first and can be opened again. The support key is made on the administrator's first visit and given to another person from People after both compare a code; they take it after comparing the support key's own code with the administrator's.

The person writes in any language, whatever their account is in. The desk asks which language the first three messages of a conversation are in; when one is in a language the answerer does not read (their screens' and those under My notices), translation is on for that conversation: each of the person's messages is shown in the answerer's language with "Show original", and a reply goes in the language the person last wrote in, with the answerer's words one press away on the person's side. A person who changes language later is caught by "Translate" on any of their messages, and "Stop translating" turns it off; the browser remembers the choice for that person. The list shows what was asked in the answerer's language the same way.

Status: auto (`desk`: what a translation may be asked; `support.it`: the real model names a message's language, a Russian one from an English account among them, translates both ways, and returns nothing for a message already in the language asked; `support`: the key made, given in a box and kept sealed, the desk for the support job only, close and open again, a person's words opening a closed request; `crypto/support`: a box the server made refused, a swapped public half refused; `staff`: who opens which page).

### 19.5 Jobs and notices
The administrator gives support, billing or marketing to a person on People, only with two-step sign-in on; each change is logged and mailed. Each person sets the days and hours they answer under My notices: the morning mail at the start of their day if anything of their jobs waits, a mail for each new request (at most one in fifteen minutes), one an hour, or nothing more; nothing outside their hours.

Status: auto (`staff`: two-step sign-in required, a job's pages to that job alone, the log, notice hours within bounds; `staff-notices`: the morning mail once at the start of the day where the person is, a new request within the hours at most once in fifteen minutes, nothing at night or at the weekend, no name or words in any).

### 19.6 Letting the one who answers read the records
The one who answers can ask from the desk (which asks them first); the person gets a card from them by name and, on "Allow for 24 hours", their device makes a day's share of the open person's records sealed to that one person, who opens it from the desk in a new tab. It ends at the hour, on Stop, when the request is closed or deleted, and when that person no longer has the support job.

Status: auto (`support`: only the person's own share recorded, ended at once when the request is closed).

## 20. Doctors on Spine

### 20.1 Opening a practice
A dentist opens `/practice`, writes who they are, gives a photo of their membership certificate and their CMSR number, writes their profile, and waits for a person; once open, they print the sign for the desk. A physician gives the certificate and the address the QR code on it opens.

- No register entry without the certificate; the certificate is a PDF or a photo by its bytes, never shown to patients, and opened by the support job only as a file.
- Every practice waits, a dentist whose number the register answers under their name too; the register is asked once and its answer, and whether the name is the same, is shown on Practices. Someone with the support job opens, declines with a reason, or declines as a fraud; the doctor is mailed, and each is in the operator's log.
- Another account with the same number or certificate is flagged on Practices, whether it is open, waiting, declined, deleted or a fraud.
- A fraud's connections end (and cannot be reopened by the patient), and its certificate, email and profile are kept after its account is deleted, until someone with the support job deletes them.
- A new name or certificate sends an open practice back to a person.
- The profile is public only while the practice is open, and shows the number as stated by the doctor with a link to the register.
- The doctor ticks the languages they speak from a list and picks when they answer from ready sentences (or writes it in their own words); a patient reads both in the language of their own screens, and a profile written before, or the doctor's own words, as written.
- On the patients' page and on the sign, "Show the code" puts the code alone on the whole screen, white in both themes with the screen kept on, for a doctor who holds a phone out; the profile's address is copied or, on a phone, shared.
- A conversation between a patient and a doctor is drawn from the same parts as the one with support (the other side's card, the bubble, the field), and the panel names the open page ("Looking at") only where the assistant is, never under a doctor's name.

Status: auto (`server/src/__tests__/practices.test.ts` on SQLite, Postgres, the accounts-only store and the browser's SQLite; `core/src/__tests__/practice-store.test.ts`; `server/src/__tests__/practice-register.test.ts` reads the register's answer). In a browser, `npm run check:doctors` (web/) drives it with the register lookup off: who the doctor is, an invented number and certificate, the support job opening it from Practices, and the code on the patients' page read as a camera would. Screens: `web/src/practice-words.test.ts` (languages and answering in the reader's language), `components/practice/CodeScreen.test.tsx` (the code on the whole screen), `components/chats.test.tsx` (the conversations' shared parts, chat-kit's), `components/ChatPanel.test.ts` (where the open page is named), `pages/public-pages.test.tsx` (the pages for doctors and for developers show the sign, the choices, a conversation and what a patient ticks).

### 20.2 Connecting with a doctor
A patient scans the code on the doctor's sign, checks the profile and chooses what the doctor may see: nothing, today's visit, or documents they choose.

- A practice cannot connect with itself, and no doctor can connect with a patient.
- A code whose key characters are not the practice's key says not to connect, and the button does not work.
- Today's visit is a link of everything for two hours, addressed to the doctor alone and said in the conversation; it lets the doctor ask Spine's assistant about it unless the patient takes that tick off.

Status: auto for the server's part (`practices.test.ts`) and the sealing (`web/src/crypto/practice.test.ts`); `check:doctors` scans the code, connects sharing today's visit, and shares a chosen document after it.

### 20.3 A doctor asks to connect after a link
A doctor signed in to an open practice opens a link a patient sent, and the page offers to ask the patient to connect, with a note.

- One ask for each link; the patient is mailed with no name in the mail; the doctor sees it waiting whatever the answer.
- "Do not let them ask again" keeps that practice's later asks from being shown.
- A doctor the link's patient is connected with already is not offered the ask.

Status: auto for the server's part (`practices.test.ts`) and the page's choice (`components/practice/doctor-side.test.tsx`); `check:doctors` opens a link of a connected patient as the doctor and finds no ask.

### 20.4 Writing to each other, and sharing what was asked
Patient and doctor write in a conversation sealed between their accounts. The doctor asks to see something; the patient's device offers documents whose words match, the patient ticks them and chooses how long, and the doctor opens them from the conversation or the list of patients.

- Each side pins the other's key, and a different key later opens nothing and is said.
- A patient who shares more than one thing with the doctor at once (today's visit and documents chosen for a month, say): "Open records" lists each, with what it holds (today's visit, everything, or how many documents were chosen, read from the patient's sealed message that came with it) and until when, and the doctor chooses; one share opens with no choice.
- Fifty messages a day for each side; ending the connection stops writing and the links listed to the doctor.
- Either side can end it. The doctor ends it from the conversation: a quiet "End the connection" in its header, then a line that says what it does (the patient can no longer write, Open records no longer opens what they shared, the links themselves stop opening the next time the patient opens Spine, they cannot connect again) and the red button. The patient's side then says the connection has ended, and the patient's device ends the links shared with that doctor; one it could not end stays listed as live, and the panel says so with a way to try again.

Status: auto for the server's part and the sealing (`practices.test.ts`, `practice.test.ts`); what each share holds, `web/src/practice-shares.test.ts`; the list of shares and the ending's words, `components/practice/doctor-side.test.tsx`. In a browser, `check:doctors` opens records with two shares (the list, then each share in a tab of its own), writes both ways (the server holding none of the words), and the doctor ends the connection: the patient sees it ended, their device ends the links shared with the doctor (a link the doctor was given no longer opens), and connecting again is refused. The patient's device ending the links, and its panel when one could not be ended, `components/practice/practice-failures.test.ts` and `doctor-side.test.tsx`.

### 20.5 A clinic's app, signed in to with Spine, sends a visit
Someone registers a clinic's app at `/clinic-apps`; a person with the support job opens it under Support, Clinic apps. A patient presses "Sign in with Spine" in the app, ticks on the consent page what it may have, and goes back to it; after a visit the app sends the documents.

- An app waits for a person before anyone can sign in to it, and a change sends it back; the consent page shows it only for a return address it registered, and sends the person back only there.
- PKCE is needed of every app, and the secret of one that has it; a code is good once, for two minutes, and not for a person who ended what they allowed. The ID token checks with the published key; each app has its own identifier for the person.
- What the device seals (name and date of birth, the health summary, the inbox) opens only with the app's key; the app's signing key is pinned when the person allows it, so a delivery signed by any other is refused from the first.
- Ending it under Account ends the app's inbox. Deleting the account that registered the app leaves the app working, with every inbox made for it, and nobody can change it until the support job gives it to another account (Support › Clinic apps, "Give it to an account", or `cli give-app`), which is told by mail and finds it on its Clinic apps page; the app's contact address is told by mail that the app has a new developer. An app that never served anyone (nobody allowed it or used it, and no clinic or inbox was made for it) is deleted with that account instead.

Status: auto for the server's part, played from docs/integrations.md (`server/src/__tests__/apps.test.ts`, `inboxes.test.ts`; the store on SQLite and Postgres in `core/src/__tests__/practice-store.test.ts`), for both sides of the sealing (`web/src/crypto/inbox.test.ts`) and for reading the app's request (`web/src/app-requests.test.ts`).

### 20.5b A clinic's app sends a visit's record with its files, or alone
The app knows what the visit was (the diagnosis, the treatment, the doctor, a result) and sends it as a `record` beside a file, or a record with no file (docs/integrations.md, step 4).

- A file with a record is one document, read from the record: its title, date, clinic, doctors, fields, results, follow-ups and tags are the ones sent; the file is kept as the original and its text layer for search, and no model reads its pages or looks for where a document ends, even where the operator has not allowed pictures to be read.
- The record's free text (`text`) is the one part a model reads; what it finds is added where the record said nothing, and never over a value the record gave. A model that cannot use it leaves the record as it is, which is a reading already; a record with no text costs no model call.
- A record alone is written out as text pages on the patient's device, so the visit has an original to look at, share and print, and is then read the same way. "Read again" reads such a document from its record again.
- A record with a key not in the guide, or a value not in its form (a date that is not a day, a type Spine does not know, a list too long), keeps the whole visit out, and the patient is told it was not taken in. Every value is kept and shown as text.
- A file sent with no record is read as any upload is (20.5). The guide asks an app to attach a record only to a file its own software made from the same data, and to send anything else (a report from elsewhere, a referral) without one.
- The document says "Sent by" with the app's reviewed name, on the owner's page and in a share's copy, and a summary the clinic wrote carries no AI label. The visit's clinic, where a record names none, is that name, never what the envelope calls itself.
- A file already in the records is left as it was, and the notice says so; a file the device's core refused is counted in the notice; a visit of more than twenty files and records takes the first twenty and says how many more were not taken in. A refusal of the whole request (no room on the plan) leaves the delivery for the next round.
- The owner splitting such a document: the part holding the file's first page keeps the record; a part split off is read from its pages. No stamp of such a file is sent to a model.
- An export and a restore keep the record, who sent it and whose summary it is.

Status: auto (`core/src/__tests__/clinic-record.test.ts`: the record checked, its strings made safe, written out as text, the clinic's values standing over the model's; `server/src/__tests__/visit-record.test.ts`: a record read with no model call, its text alone read and added, the record kept when the model fails, a record alone made into pages, a record that does not check refused, a picture with a record taken where pictures are not read, the ordinary upload keeping no record; `web/src/crypto/inbox.test.ts`: a visit with records opened, the visit's title, date and clinic filling what a record leaves out, a record not in the guide's form keeping the visit out).

### 20.5c A clinic's app sends a large file with a visit
A cabinet keeps a CBCT or another file too large for a delivery and sends it as a study (docs/integrations.md, "A large file in a visit").

- The app starts a study with the inbox's token, seals the file in chunks of 4 MiB, sends the sealed bytes in pieces (from the staff's browser straight to Spine on a disk, to the bucket's own session on a bucket), finishes it, and names it in a visit's `studies` with the key that opens it. Spine sees the size, never the content.
- The patient's device records the offer, sealed in the vault, and takes the visit out of the inbox. On the Upload page the person sees the file's name, its size, who sent it and that it will use their storage; they take it in or decline it. A study not taken in thirty days, one not finished in a day, one whose inbox the patient ended and all of an account's when it is deleted are removed, bytes and rows.
- Taking it in reads the sealed study a chunk at a time, opens each chunk in its place, and saves the file to the vault in pieces of 16 MiB without holding more than a piece and a chunk or two; a reload goes on from the pieces saved. A study that is not what the visit said (another inbox's or study's, a size, a chunk that does not open, a hash that is not the one named) is not kept.
- A kept file is downloaded from the same page: through the save dialog where the browser has one, in any size; elsewhere gathered into one download up to 256 MiB, and above that the page says a computer's Chrome or Edge is needed. No model reads a kept file, and nothing sends it anywhere or puts it in a share; it is not part of an export.
- A scan sent in scan-kit's packed form can also be looked at there ("Look at the scan"): it opens over the page at its middle image, drawn as the clinic saved it, and the slider, the two buttons or the arrow keys move through the images; only the pieces that hold the image shown and the few after it are read from the vault. Its slices may be stored uncompressed or compressed (deflated, JPEG Lossless, JPEG 2000, JPEG-LS, RLE Lossless, 8-bit JPEG baseline: check:clinic-app sends one in RLE Lossless). It shows and does nothing else, and says it is not a tool for diagnosis. A scan it cannot open says so and can still be downloaded; a file in any other form has no such button.
- Each file is also an entry of its own among the documents, made when it is offered from what the visit says of it (its name as its title, the visit's date, the clinic) with no model: it is in the list, the timeline, search and what the assistant can look at, and the documents of its visit are proposed as one episode with it. Its page is the file, not pages and text: taken in or declined there as on Upload, and once saved a scan is drawn in the page in the same viewer, with Download and Remove (someone who only reads the records can look and download). Removing or declining the file removes its entry, and deleting the entry removes the file once it is saved (before that it is declined on its page, which tells the clinic's app). A correction of the visit replaces the entry as it does the visit's other documents. A link or an export that holds the entry holds its one page, which says the images are not part of it. A file kept before files had entries gets its own while the app is open, in its visit's episode if it was not saved yet; one saved already no longer knows its visit, so it is put in an episode by hand.
- An inbox holds at most five studies waiting, a patient's inboxes 8 GiB together, and a study at most `SPINE_INBOX_STUDY_MB` sealed (2 GiB of content by default); past them the app is told `full` or `too_big`. The patient's device sets no size of its own; a file taken in counts against their storage.

Status: auto (`server/src/__tests__/inbox-studies.test.ts`: the pieces, resume, the limits, a retried start, expiry and the sweep, the ending of an inbox and the deletion of an account; `kept-files.test.ts`: the device's pieces, the offer and its acceptance; `web/src/study-take.test.ts`: a chunk at a time, the memory held, resume, every refusal; `kept-download.test.ts`; `kept-scan.test.ts`: which files open, the pieces read for an image; `kept-files-card.test.tsx`: the button and the dialog, and the scan's page before and after it is taken in and for someone who only reads; `visit-record.test.ts`: the entry made from what the visit said, with no model, its page naming the scan, one episode with the visit's record and not another visit's, removing either removing both, an entry not deleted while its scan waits for the person, and the entry of a scan kept before each had one; `kept-files.test.ts`: which files the device asks an entry for; `clinic-visit.test.ts`: what the visit says of each file goes with its offer; `check:clinic-app`: a 40 MB scan through a real Chrome, byte for byte, then looked at and moved through with the keys, then opened from its own entry, drawn in the page and proposed as one episode with the visit's record).

### 20.6 A link for an appointment, made when it is booked
The patient books in the clinic's app; the app sends them to Spine with the appointment's time and the clinic it is at; they give the link and go back.

- The page names the clinic as Spine has it and says when it will be able to open the records.
- The link opens two hours before the appointment and ends two hours after; before then every reader route gives nothing and the reader's page says when it opens.
- Its address is sealed to the clinic's drop box, so the app's server stores it sealed and the people who may review the clinic's deposits open it; that goes back to the app sealed from the app's inbox, after the `#`; a no goes back the same way.
- A clinic that is not the app's, or whose drop box takes nothing now, is refused before the page asks anything, and the app is told which.
- The device seals the address only to a drop-box key the app vouched for: its certificate must check with the app's signing key the device pinned when the person allowed the app. A key without one (a drop box set up before the certificates) or with one that does not check gets no link, before any link is made, and the person goes back to the app with `clinic_unavailable`.
- The key is checked for the clinic the app asked for, and a browser takes no older version of a clinic's drop box than it took before. An app's inbox that Spine shows with no pin, or, in a browser that saw it, with another app or none, gives no link and takes nothing.
- Only for an app the person allowed to ask for links, and only with the records its visits go to open.

Status: auto for the server's part (`server/src/__tests__/shared.test.ts`, `share.test.ts`, the clinic's key and its certificate in `patient-deposits.test.ts`), the window and the answer's address (`web/src/app-requests.test.ts`), the sealing and the certificate's check (`web/src/crypto/inbox.test.ts`), and the whole of it in a browser (`check:clinic-app`: the reviewer's key opens the address, the app's does not). The page for a key without a good certificate is driven by no check.

### 20.6b The app learns what happened, and the patient sees what it did
The patient's device takes in a visit the app sent; later the patient stops its visits, then ends what they allowed; another patient deletes their account. The app asks Spine every few minutes what happened; the patient opens "What it did" under the app on Account.

- The app reads, by the patient's `sub`, that the visit was taken in (by the id it was given when it sent it), that the inbox was disconnected, that it was ended, and that the other account is gone; nothing it did not need, and never what was sent.
- Spine answers and never calls the app. The app proves itself with an assertion signed by its own key, each good once; another key, another route, a long one or one used before gets nothing, and so does a closed app.
- The patient reads when the app was allowed, signed them in and sent them something, and when they stopped or ended it; nobody else reads it.
- A deleted account leaves only an "ended" for each app, without the account, for thirty days; everything goes after a year.

Status: auto (`server/src/__tests__/app-events.test.ts`).

### 20.6c The patient lets an app send their history after the first day
A cabinet the patient starts visiting later wants to send their file. Under Account, at the app, the patient presses "Allow it to send my history now".

- It opens the larger limits for the same hours as an inbox's first day, once: not while one is open, and not within a day of one beginning (the card says when it may be allowed again); only the patient's own session on their own connection opens it, and an ended connection has none.
- The app's feed says when it was opened and until when (`history_window`); the patient's list under "What it did" says they allowed it.
- While it is open the inbox takes the operator's history limits and after it the usual ones; an inbox from before the column has only its first hours.

Status: auto (`server/src/__tests__/history-window.test.ts`, `web/src/components/history-line.test.tsx`, `core/src/__tests__/delivery-columns.test.ts`).

### 20.6d A patient sends the clinic a file from its app, and a person of the clinic decides
A patient of a dental clinic's app has a scan on their phone and sends it to the clinic from the app. They signed in to the app with an email code and have no Spine account. It waits for a person of the clinic, who accepts it into the patient's file or rejects it.

- The app's server opens a drop-box session for the clinic, proving itself with its own key, and hands it to the patient's browser; Spine is told no patient and no account. The browser sends the file sealed under a key of its own, and the key, name and type (and the app's id for the patient) sealed to the clinic's drop box, so Spine reads nothing of it, once the app's own key has checked its certificate of the drop box's key. It goes in resumable pieces like a large record and waits, not in any file.
- The start answers the deposit's own secret once; the browser sends it with every later call about the deposit, from a later session of the clinic too. Without it the deposit is not there, whichever session asks.
- A reviewer (the owner, and by default admins and doctors) lists what waits with its size, opens the header with the drop box's key (and learns whose it is from it), and may read the file on purpose. **Accept** files it into a care file as a small record the reviewer's device sealed (no bytes are read or moved, so a gigabyte file is as light as a small one), and above the clinic's limit (100 MB unless set) needs the size said back; **reject** deletes the bytes. One deposit at a time; of two decisions at once one has it; the care file's write rules apply.
- A reviewer who leaves, or a role taken off, takes its keys of the drop box and it takes no new deposit until a new version is made. What nobody reviews in 30 days is removed with its bytes, as is an upload not finished in its day.
- The clinic's log says who made (`patient`), read, accepted, rejected or let expire each deposit, never what was in it; nothing of it is in a patient's Spine or the app's feed: the app tells its patient.
- A drop-box session does nothing but this, for its one clinic: none of a clinic's people's routes open to it, and the people's sessions open none of its own; another clinic answers it `404`; only the clinic's own app's server opens one, each proof once. An app that is no longer open stops new deposits and ends the uploads on their way.

Status: auto (`server/src/__tests__/patient-deposits.test.ts` on every engine, the secret and the certificate among it, `server/src/__tests__/spine-client.test.ts` for the app's side through spine-client, `server/src/__tests__/silent-signin.test.ts` and `web/src/app-requests.test.ts` for the scope that is gone, `check:clinic-app`).

### 20.6d1 A person of the clinic signs in from their own page, and is told when a key changes
A dentist signs in to the clinic's app with Spine at the start of the day, and the clinic's records open in their browser. The app's server never holds what opens the clinic, and when someone makes a new key for the clinic's drop box, the owner hears of it from Spine.

- The app's page makes a key in the browser that script cannot read out, sends the person to Spine with `openid clinic`, and gets the code back in the address's fragment, which never reaches the app's server. The page redeems it with a proof by its key and no secret, and opens a session bound to that key; every call to the clinic's records carries a fresh proof. A code redeemed with the app's secret is refused, and so is a token or a session sent without a proof by its key, with another key's, for another call, or a second time.
- A sign-in that asks `clinic` cannot also ask for a patient's scope. Sessions made before calls were proved open nothing: everyone signs in again once.
- When an owner or admin makes a new drop-box key, the owner and everyone it was sealed to get a mail naming who made it, and see it beside the app under Account for a month; when a clinic is made, its owner does. The app does not show these and cannot stop them.

Status: auto (`server/src/__tests__/backbone-proof.test.ts` on every engine, `server/src/__tests__/mail-i18n.test.ts` for the mails in each language, `server/src/__tests__/spine-client.test.ts` with the package's page side, `check:clinic-app`: the code in the fragment, the app's secret refused, the page's key not exportable, the mails in the outbox and the Account's list).

### 20.6d1b The app knows who works at its clinics, and a role changes without starting over
A dental clinic's app shows its calendar and its patients' phone numbers to the clinic's people. A receptionist is promoted to doctor; later a doctor leaves.

- When someone signs in to the app as a person of the clinic, Spine's signed ID token names their clinics in that app and their role in each; someone in none gets an empty list, and a patient's sign-in has no such list. The app gives access to its own data by that, not by what the page says.
- The app's feed tells it when someone joins, changes role or leaves (removed, or their Spine account deleted), with the person's identifier for that app; when the owner's account is deleted, it tells that the next member owns the clinic. With its own key, the app can read a clinic's whole list again, and nothing of another app's clinics.
- The owner (or an admin, for doctors and the front desk) changes a role in place: the person stays the same member, with their history and care teams. Moving to the front desk takes them off every care team; an admin who moves down stops opening the files the clinic opens to admins; what they held keys of waits for a new version. Nobody makes or unmakes an owner, or changes their own role. The person gets a mail from Spine naming who changed it.
- Each record keeps the role its writer held when it was stored, and the clinic's log the role before and after each change: the app follows the pointer to a patient's care file by the role it was written with, so the doctor moved to the front desk keeps their patients' charts whole, and the receptionist made a doctor does not make their old pointers trusted.

Status: auto (`server/src/__tests__/backbone-members.test.ts` on every engine, `core/src/__tests__/record-roles.test.ts` for the roles kept and filled in on both engines, `server/src/__tests__/mail-i18n.test.ts` for the mail in each language).

### 20.6d2 A patient reads their chart in the clinic's app
A patient signed in to a dental clinic's app with Spine opens their chart: what the clinic chose to show them of their care file, the latest version and the earlier ones.

- The patient's dentist (on the care file's care team, or the owner and admins where the clinic opens care files to them) saves the chart; their browser also seals a copy to the patient's own public key and keeps it on Spine as a new version. The front desk, and anyone who only reads the file for some hours after an ask, cannot write one.
- The key is made on the patient's device from their Spine account, one for each app, and never on the app's server. The app's page makes a key of its own for the sign-in and sends it signed by the app's server for this patient; the patient's device checks the signature against the app's keys it pinned when the patient first allowed the app, tells the app the public half of the patient's key, and seals the key's seed to the page's key. The app's server passes it to the page unopened and cannot open it; the page keeps the key in memory for the visit.
- A page key the app's pinned key did not sign for this patient gets nothing, and when Spine shows the app with keys other than those pinned, the permission window says the app's keys changed. The key goes only to an app with a secret, and never in a silent sign-in.
- When the patient comes back and the page has no key, the app sends them to Spine with `prompt=unlock`: their records open on their device, no window is shown, nothing they allowed changes, and the page gets the key again.
- The patient's browser reads the copy by its id alone, with no session, and opens it; each read is in the clinic's log as read by `patient`. An id that is no copy is `404`, and too many from one address `429`.
- Spine knows neither who the patient is nor whose copy is whose, and cannot open a copy. A patient who signs in to the app another way (an email code) has no copy, and asks the clinic. A copy ended by the care team reads nothing again; when the patient ends what they allowed the app and allows it again, the key moves to a new version, and the clinic's next save seals the copy to it.

Status: auto (`server/src/__tests__/patient-copies.test.ts` on every engine; `server/src/__tests__/copy-key.test.ts` for the key's version, the pin kept with the approval, the unlock and the refusals; `web/src/copy-key.test.ts` for the key made on the device, the page key signed for this patient and the pinned app keys; `check:clinic-app`).

### 20.6e The app learns what became of what it sent
The patient's device takes a visit in, takes part of one in, or refuses one (not in the form, not signed by the key pinned for the app, or a certificate that does not hold); it takes a large file in, or the patient declines it, or its time passes. The app reads each in its feed.

- A visit the device took in is `taken` (with how many files were left out when part was); one it refused is `refused` with a coarse reason (form, signature, certificate or other) and is never also told as `taken`; a device from before these reports tells `taken` as it did.
- A large file is `study_taken`, `study_declined` or `study_expired`, with its id and, where the device knew it, the delivery of the visit that named it; none holds any content.
- The patient reads that something was not accepted, took in or declined a large file, or one was not taken in time, under "What it did"; nobody else reads it.

Status: auto (`server/src/__tests__/delivery-outcomes.test.ts`, `web/src/clinic-visit.test.ts`, `web/src/crypto/inbox.test.ts`, `check:clinic-app`).

### 20.6f A returning patient signs in to the clinic's app without the permission window

**Who:** a patient who allowed the clinic's app before. **What happens:** the app sends them to Spine asking only who they are, with `prompt=none`: if they are signed in to Spine they go straight back with a code and the app signs them in; if they are not, the app sends the same request without it, they sign in to Spine and see "Continuing to the app" with a Cancel, and go back; a request for anything the device must seal, a changed request, a first approval, an ended one, or an app that asked for the window (`prompt=login`, `prompt=consent`) shows the window as always; if Spine cannot be asked (its limit, the network) the patient gets the window, never a dead end. Their inbox and what waits in it stay as they are; before a full approval ends the inbox, their device takes in what waits. **Status:** covered by `server/src/__tests__/silent-signin.test.ts`, `web/src/remembered.test.ts`, `web/src/inbox-intake.test.ts` and the `check:clinic-app` browser check.

### 20.6g A clinic corrects a visit it sent
The app sends a visit that names an earlier one of its own (`visit.replaces`). The patient's timeline shows the corrected visit and keeps the earlier one as an earlier version.

- The earlier visit's documents leave the lists, search, shares and trends while the corrected visit has a document that is shown (readable, confirmed, not set aside); until then, or if the correction is deleted, the earlier version stays. They open from "Earlier versions of this visit" on the corrected document's page, and a replaced document names the first shown document of the visit that replaced it.
- Only a delivery of the inbox the correction came to counts: another inbox's, an unknown one, the patient's own upload, one not in the form, or the visit's own names nothing, and the visit is taken in as a new one; a file already held replaces nothing.
- A chain of corrections leaves one version standing; a correction made from a stale copy replaces the latest, and one that names an earlier visit when the visit that replaced it is gone replaces that. An exported archive restores the same latest versions, and a mark naming no visit of the archive or the account is dropped.
- A correction none of whose files was kept (each already held, byte for byte) is told to the app as taken with a count, so it knows the correction did not land. A link made for chosen documents that held the replaced one shows nothing of it and is not widened to the replacing visit; a link for everything shows the latest.

Status: auto (`server/src/__tests__/visit-record.test.ts`, `core/src/__tests__/contract/store-contract.test.ts`, `server/src/__tests__/archive.test.ts`, `web/src/components/document-parts.test.tsx`).

### 20.7 A clinic keeps its records on the backbone
The owner of a clinic signs in to its app with Spine (with the clinic scope), sets the clinic up and prints the recovery key; staff join by invitation; the app keeps each patient's file as sealed records; the owner reads the log.

- A session only from an open app's token with the clinic scope; a clinic is reached only through the app it was set up with, by its active members, with the role each step needs.
- Records come back exactly as sealed, each read and write logged; the clinic's bytes are bounded.
- A member reads once the key is sealed to them; removed, they reach nothing, and the key moves on for exactly those left; the recovery key opens every version on the owner's new device.
- The owner's account deleted passes the clinic to the next member; a clinic with nobody else goes, with its records.

Status: auto (`server/src/__tests__/backbone.test.ts`, `core/src/__tests__/backbone-store.test.ts` on SQLite and Postgres, the keys from the guide in `web/src/crypto/backbone.test.ts`).

### 20.7b A clinic keeps a scan of any size
A doctor's app keeps a CBCT scan of several hundred megabytes in a patient's care file: it seals it as a stream, sends it in pieces, picks up after a dropped connection, and reads it back.

- The upload is started with its size, for one file and one key version, by someone who writes the file, with room in the clinic for it beside what is kept and what is on its way.
- On a disk, Spine takes the pieces with a token in a header; on a bucket, the app sends them to the bucket's own session. A gap is not taken, a piece held already is not written twice, and how far it got can be asked of either.
- It becomes a record only when every byte is there and the store holds exactly the size declared; it is read back streamed. One not finished in a day is removed and counts no more.
- Each person's calls are limited for their session, not for the address the clinic's staff share.

Status: auto (`server/src/__tests__/large-records.test.ts`: on a disk end to end, and on a stand-in bucket; the bucket's session requests against a stand-in of Google's API).

### 20.8 Whoever builds a clinic's app reads the documentation, and sees what the app used
A developer opens `/developers`, reads the guides there, points their coding assistant at Spine's documentation MCP server, and later sees what their app used each month on `/clinic-apps`; Spine's support job sees the same beside the app.

- Registering the app makes its keys in the browser, offers the key file and waits until it is saved; a sealed copy is kept only for an account with a second step, and opens only for it. A change never touches the keys; replacing them sends the app back and tells the support job.
- Every route an app calls is in the description (`/api/openapi.json`), and none it does not serve; each names a section of a guide that exists.
- The MCP server lists the routes, gives one with its guide section, reads and searches the guides, from any origin and with no key; it calls no route.
- Sign-ins, people (once a month each), deliveries and backbone records with their bytes are counted for the app, and its clinics and stored bytes shown; nobody is named, and only the app's owner and the support job read them.

Status: auto (`server/src/__tests__/developers.test.ts`, the keys in `apps.test.ts` and `web/src/crypto/app-keys.test.ts`, the counts in `server/src/__tests__/apps.test.ts` and `backbone.test.ts`, `core/src/__tests__/practice-store.test.ts` on SQLite and Postgres, the page in `web/src/pages/public-pages.test.tsx`, the guides' Markdown in `web/src/components/LegalText.test.tsx`).

### 20.9 Whoever builds a clinic's app tries it on a test copy of Spine
A developer runs Spine on their own machine with no AI service, makes invented people with one command, registers their app there, opens it with another, signs a patient in to it and sends a visit, and reads the mail the copy would have sent in a file.

- `sandbox-people` makes a developer, two patients, a dentist with an open practice and a front-desk account, each password printed once; run again, it changes nothing; on a real address it refuses.
- `open-app` opens a waiting app, logged as done from the command line; a declined app stays declined.
- `SPINE_MAILER=outbox` writes each mail as a line in a file only its owner reads, and a server with a real address refuses to start with it.
- The app registered on the copy signs a patient in, opens what the patient's device sealed to it with its key file, and delivers a visit the patient's device takes in.

Status: auto (`server/src/__tests__/sandbox.test.ts`; the whole of it in a browser by `web/browser-check/clinic-app.mjs`, `npm run check:clinic-app`).

### 20.10 A clinic chooses who opens each patient's file
The owner chooses that a patient's care file opens to the doctors treating them and to the admins; the front desk makes a new patient's care file for a dentist, keeps the shared desk file (name, phone, appointments), and asks to open the care file when the patient is at the counter.

- The roles are owner, admin, doctor and front desk; the owner chooses `care_team_and_admins` or `care_team`, and every patient has a care file.
- A care file has its own key, sealed to exactly those who open it and to the recovery key; anyone else (a doctor not on its care team, the desk) gets `403 ask` from its records, and does not see it in the list.
- The desk is never on a care team; it asks, and someone who opens the file gives it 1 to 12 hours of reading, after which Spine refuses it again.
- Someone taken off a care team, removed from the clinic, or deleted, and the admins when the owner closes care files to them, leave the file stale: no record is taken until a new version of its key names exactly those who open it.
- The owner keeps the printed recovery key's way back to every care file; every step is in the log.
- The owner or an admin deletes a care file the clinic no longer keeps (one whose records were copied into a new one, after its key's 200 versions); its records, copies and the deposits filed into it go with their bytes, and the log says who deleted it.
- The dentist's app keeps what it knows of the patient now as the file's state: it reads it in one call and saves it whole; when the desk or another doctor saved a newer one in between, Spine refuses the save until the app has read that one, and every state replaced stays in the file's history.

Status: auto (`server/src/__tests__/backbone.test.ts`, `core/src/__tests__/backbone-store.test.ts` on SQLite and Postgres, the keys in `web/src/crypto/backbone.test.ts`; deleting a file in `server/src/__tests__/patient-copies.test.ts` and `patient-deposits.test.ts`).

## Gaps found while writing this

Found by checking each scenario against the code.

Fixed: signature stamps not being read (now read as small crops when image reading is on); search covering only titles and summaries; splitting or joining replacing reviewed edits without asking; the upload type not being checked on the server (and a duplicate leaving a copy on disk); a failed upload that could not be retried without image reading; and the same doctor appearing twice under two spellings with no help finding them (now suggested for confirmation); and search results not saying why they matched (now an excerpt with the match highlighted).

Still open:


## Not covered yet

Things people will reasonably ask for that no scenario above promises: other photo formats such as WebP where the browser cannot draw them, signed exports (an imported export is believed; SECURITY.md S-26), reminders on the device itself rather than by mail, sharing a chart, and merging two uploads' history. Add a scenario when one is wanted.
