# Design

How Spine looks and reads, and the rules a new screen follows. A few of today's screens break one; they are listed [at the end](#where-the-screens-differ-today). The values are written once, in `web/palette.js` (colours), `web/tailwind.config.js` (typefaces) and `web/src/index.css` (the few classes Tailwind cannot say); this page names them and says what each is for, and does not repeat them. Where a rule is held by a test, the test is named.

## What Spine is, on a screen

Software for keeping, organising and sharing a person's own documents. It is not medical software: it does not diagnose and it gives no medical advice, and the screens never read as if it did.

- The front page says so under its headline, before its button (`public-pages.test.tsx`).
- A mark such as "Low" beside a value is what the range printed on the report says, never Spine's opinion, and the range is shown with it.
- A group of documents is an "episode of care", not a "medical episode".
- A page makes no claim that SECURITY.md, the README or the code does not make, and shows no invented figure, logo or testimonial.

## Two grounds, one product

The public pages and the app share the pine and the typefaces and differ in their ground, so a visitor knows which side of the sign-in they are on.

| Where | Ground and text | Accent | Tokens |
|---|---|---|---|
| The public pages (`components/PublicPage.tsx`) | stone and a near-black pine ink | pine | `paper`, `ink`, `accent`, `surface`, `tint`, `band`, `band-fg` |
| The app, the admin pages | the grey scale | pine | `gray-*`, `brand-*`, `white` for a card or a field |
| A printed sheet in a drawing | white in the light theme, Gruvbox's cream in the dark one, where white glares | brass for its small marks, honey for a highlighter | `sheet`, `sheet-ink`, `brass`, `honey`, `accent-stamp` |

- A screen names a token and never writes a colour of its own, so the look changes in one file, `web/palette.js` (`hygiene.test.ts` refuses a colour written on a screen). What cannot read a token (the mails' dark scheme, the browser's bar, the mark in a dark mail) copies its value, and `palette.test.ts` holds the copies and the contrast of words in both themes.
- The dark theme is a palette of its own, Gruvbox's colours on its hard ground: a warm charcoal (`#1d2021`), cream words, and Gruvbox's aqua in place of the pine, so Spine stays green. Where a colour carries a meaning it keeps its colour family in both themes (green is done, amber is to check, a lab result's label is blue and a consultation's indigo), and inside each theme the labels are kept apart: Gruvbox's own blue, purple, green and yellow are moved for that, since its blue is nearly a grey, its green an olive and it has one yellow where the screens use two (`palette.test.ts` holds both rules). It is set from the person's choice or their device (`public/theme.js`). Each name keeps its job in both themes (`gray-50` the page, `gray-900` the words, `brand-600` the main colour), so a screen needs no `dark:` class. `white` is the surface of a card and is dark in the dark theme; `snow` is white in both, for what lies over a photo or a scan.
- A filled main button in the dark theme is the vertebrae's quiet green (`--button`, `#466549`) with cream words, a step lighter under the pointer, not Gruvbox's bright aqua, which glared where a button stood alone on a dark page; links and small marks keep the bright aqua. One rule in `index.css` gives it to every `bg-brand-600` or `bg-accent` button or link, so a screen writes its button as before.
- `band` is the section that stands out, used once on a page, for the thing the page most wants read (who can see what): the ink's dark in the light theme, and in the dark one Gruvbox's raised ground (`bg1`), a step above a card.
- `honey` is the one warm colour. It marks a value on a drawn sheet as a highlighter would, and nothing else.
- A drawn sheet keeps its dark ink and its pine stamp in both themes: only the paper turns from white to cream. A control drawn on it (the front page's choice of language) is in `accent-stamp` with white words, not the page's `accent`, since Gruvbox's aqua on the cream is 1.9:1 (`palette.test.ts`, `public-pages.test.tsx`).
- The state colours (red, amber, green, sky) say a state: an error, something to check, done, a notice. They are not decoration.

## Type

- Literata (`font-display`) for the headings of the public pages, the title of each page of the app, the title of a card on the way in (signing in, signing up, opening the records), a figure or a name set large (a price, a person's age) and names on a drawn sheet. Inter (`font-sans`) for everything else. The monospace face is for what a printer or a machine wrote: the lines of a drawn sheet, a date or page number in a drawing, a build's stamp, a code to copy.
- Both typefaces ship with the app, so no page loads anything from another host.
- Sentence case everywhere. No label in capitals, no eyebrow line above a heading, no single word of a heading in another colour or in italics.
- Running text is kept to a readable width (`max-w-2xl`), also on a wide screen.

## Shapes

The shape of a thing says what kind of thing it is.

| Thing | Shape | Example |
|---|---|---|
| An action | a rectangle with a 4px corner (`rounded`), filled or outlined | Try the demo, Save, Revoke |
| A value that matters on this screen | an outlined 4px rectangle with an arrow (`TOP_BAR_CONTROL` in the top bar) | whose records are open |
| A value set once | its own words and an arrow, no outline | the language |
| An icon with no words | a circle | the theme switch, closing a panel |
| A state or a filter that is on | a pill (`rounded-full`) | "Check", a tag, a chosen filter |
| A surface | an 8px corner (`rounded-lg`) | a menu, a card, a dialog |
| A printed sheet in a drawing | `.leaf` | the lab report on the front page |

- One filled button on a screen: the thing most people came to do. The others are outlined, or links.
- A link in a sentence is underlined. An action is never styled as a pill, and a state is never styled as a button.
- Something that weakens or deletes is quiet (outlined, or a link) and asks before it acts. The button that confirms it, in that second step, is red and filled (`action({ kind: 'danger' })`): the person has already chosen it once, quietly.
- An action has three sizes: small in a row of controls, beside a value, in a menu or a card's corner; normal for a screen's or a section's action; large for the action a form or a phone's screen ends in, often as wide as its column. On a dark band an action is outlined in the band's own colour (`onBand`).
- A field's name stays: a label above it, what to know about it under it, and what is wrong with it under that, where a screen reader finds both with the field (`Field`). A placeholder is gone at the first letter typed and is no field's name.
- What a screen says back is one of three (`Notice`): an error in red, something done in green, and what matters and is not wrong as a sky panel.

The shared classes: `BUTTON` and `BUTTON_LINK` (the public pages' filled button and the link beside it) and `TextLink` in `components/PublicPage.tsx`; `TOP_BAR_CONTROL` in `components/LanguageSwitcher.tsx`; the app's action buttons, `action({ kind, size, full })` in `components/buttons.ts` (filled, outlined, the red of a confirmed deletion, and on a dark band; small, normal and large), with `buttonClass`, `secondaryButtonClass` and `outlinedButtonClass` named there for a form's large filled and outlined buttons and the small outlined one; `fieldClass`, `Field` and `Notice` in `components/AuthCard.tsx`. A screen uses these and does not write the classes out again: `buttons.test.ts` fails on an action button spelled out by hand.

## A public page

Every public page is built from the same parts in `components/PublicPage.tsx`, so the header, the footer and the rhythm are one.

- `PublicPage` is the header (the pages, the language, the theme, Sign in), the footer and, on a wide screen, the rail of vertebrae at the left edge: one for each section, the one being read in pine.
- `PageIntro` is the page's one `h1` and at most a sentence under it.
- `Section` is a heading and its text. On a wide screen the heading stands in the margin and the text beside it, so the left column reads as the page's outline; on a phone the heading is above its text. `wide` gives a table or a drawing the whole width, under its heading.
- `Closing` is the ending of a page whose next step is to try Spine: the same line and the same two actions wherever it stands, the demo first. A page has at most one, at its end; a page of detail offers the demo nowhere else, and the page for doctors, whose reader was sent a link, has none.
- A page of detail that would be long is a few open sections, each a heading, a sentence or two and a picture, with the rest folded under it (`<details>`), one tap away and still in the page a search engine reads. A link to a folded part opens it (`scroll-to-hash.tsx`).

A page is read from its headings, its pictures and its buttons, since most visitors read no more. So:

- A page has one job, and its first screen shows the thing itself rather than describing it.
- Each section says one thing. Two sections that say the same thing are one section.
- The words a visitor meets with nothing opened are counted, and a test fails when a page grows past its count (`WORDS` for the front page and `OPEN_WORDS` for How Spine works, in `public-pages.test.tsx`). A sentence that is cut goes to the page that already says it in full, behind a link.

## Drawings

The public pages' pictures are drawn in code (`components/PublicDrawings.tsx`, and `components/PracticeDrawings.tsx` for the doctors' and developers' pages), not image files, so they follow the theme and the language.

- A drawing shows the product doing its work on a document: a report read, a value over the years, a link's slip, the page a doctor opens.
- Every record in a drawing is invented: the names, the clinics, the values, the dates. No real document is ever copied into one.
- A printed sheet is a `.leaf`: paper, white in the light theme and cream in the dark one, monospace lines, a `.hl` highlighter over what was read from it.
- Where a drawing shows one of Spine's own screens, its words are that screen's words, through `t()`, in a language the screens are written in. Only the documents in it are in another language, since documents are translated into more languages than the screens are written in. The one exception is the page a doctor opens, drawn whole in Italian, since that page is one its reader sees in Italian (`public-pages.test.tsx` holds its words to `it.json`).
- A drawing is one image to a screen reader (`role="img"` and an `aria-label` that says what it shows), unless it has buttons or is made of sentences, in which case its parts are read as they are.
- An example must make its point in every language. The front page's foreign report is Romanian for a reader of English and Italian for a reader of Romanian (`PAPERS`, `READINGS`).
- Motion is used once on a page, to draw the eye to the one thing it is about, and is off under `prefers-reduced-motion`.
- A page that confirms something (a payment) is open, not a card on the ground: a Literata heading at the size of a public page's, one sentence, one button, and the facts as a short spine (`ReceiptSpine.tsx`: a filled vertebra for what has happened, a part-filled one for what is awaited, an outline for what is to come, the dotted axis running on below). Each fact is a sentence, with no label over it.

## Words

- Things are called what the person calls them, and one thing has one name on every screen, in the mail and in the documents. Romanian says "documente"; a page is named the same in the header, the footer and its own title.
- A button says what happens ("Try the demo", "Revoke"), and the action keeps that name through the flow.
- An error says what happened and what to do, without apology. An empty screen says what to do first.
- Plain verbs, no filler, nothing that sells where it should say. A security claim says its limit in the same sentence (the relay "does not store or log", not "cannot see").
- A heading can be skimmed: it says the thing, not a slogan about it.

## Languages

- The screens are written in English, Romanian, French and German, and the pages a share's reader meets in Italian and Spanish too. A new string needs its entry in `ro.json`, `fr.json` and `de.json` (and, on a reader's page, `it.json` and `es.json`), and an unused one is removed (`i18n-coverage.test.ts`). Italian and Spanish address a doctor as "Lei" and "usted". Romanian addresses the reader as "tu", French as "vous", German as "Sie".
- Documents are translated into more languages than that. The language list offers the four where there is nothing to translate (the public pages, signing in), the four and a row that opens the rest where there are documents (the app, the demo), and every language at once to someone a link or a card was sent to (`LanguageSwitcher.test.ts`).
- The legal texts are in English only, and a line above them says so in the reader's language.
- Dates, numbers and money are written as the language writes them, also inside a drawing.

## The floor

Every screen works at phone width without scrolling sideways, in the light and the dark theme, with a visible keyboard focus and targets a thumb can hit. Text on its ground keeps a contrast of at least 4.5:1; the lightest grey allowed for text is `gray-500`, a placeholder included, and a test refuses a lighter one on any screen (`hygiene.test.ts`).

## Checking a change

- `npm test -w spine-web`: the public pages' structure, their word counts, the names of things, the language lists.
- `npm run check:browser` and `npm run check:app` (in `web/`): the built app in a headless browser, at desktop and phone width.
- Look at it: build, serve the build, and read the page at 1440 and 390 px in both themes and in a second language before calling it done. A page that passes its tests can still be a page nobody would read.

## Where the screens differ today

These break a rule above. A new screen follows the rule, not the exception.

- **Labels in capitals.** Small headings in the app are still in capitals: the phone's menu, the account page, the years of the timeline and of the invoices, reminders, the emergency card, the assistant's sources, and the overview and the years a share's reader sees. The public pages have none.
- **`honey` off a drawn sheet.** The pricing page tints the family section, the yearly switch and a plan's extra pages with it, and "Show me" puts a halo of the same colour round the control the assistant named.
- **`band` twice on a page.** The pricing page uses it for the trial and again for the plan it features.
- **Motion more than once on a page.** The front page has three drawings that move as they appear: the report, the value over the years and the family's spines; How Spine works has two, the first two of those.
