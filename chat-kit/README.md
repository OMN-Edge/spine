# chat-kit

A chat for a web app, as a chatting site has it: a button that opens a panel over the page, a panel that fits above a phone's keyboard and holds the page still behind it, a box that grows as a question is typed and sends on Enter where there is a keyboard, answers in Markdown, and the screen read in the app's own words so an answer can name a control and mark it on the page ("Show me").

It draws and reads; it does not talk to a model. The conversation (what is sent where, what is kept, the tools) is the app's own, on its own server.

It came out of [Spine](../README.md), which is its first user, and imports nothing of Spine's (S17 in `docs/structure-rules.md`; `src/__tests__/boundary.test.ts`).

## What is in it

| Part | What it does |
|---|---|
| `ChatButton` | Opens the chat. A pill with its word on a wide screen; on a phone a round button the person can drag to the side where it covers nothing, kept on the device. It steps aside while the page is read downwards, while a field is written in, and while the page asks something in an alert dialog (`useSteppedAside`). |
| `ChatFrame`, `useChatFrame` | The panel: a card at the right on a wide screen, the whole visible screen on a phone, sliding in and out. With a phone's keyboard up the panel is the height of what can still be seen, and only what is marked `data-chat-scroll` and the text box scroll in it. |
| `askBox`, `askText`, `useGrowingBox`, `sendsOn`, `SendButton`, `Thinking` | The box a question is typed in, the arrow that sends and the square that stops an answer, and the dots while one is coming. |
| `UserBubble`, `OtherMessage`, `WriteBox` | What the person asked; what another person wrote, with the app's mark beside their name; the box to write to a person. |
| `Markdown` | Paragraphs, lists, bold, italic, code, and the app's citations (`[D1]`) as whatever the app draws for them. Elements, never HTML: a tag in an answer stays text. |
| `chat-kit/screen` | No framework. The screen's headings and controls, top to bottom, in the app's own strings only (`appWords`, `readControls`, `describeControls`), to tell a model what is on the screen; the controls an answer quotes (`quotedWords`) and the one to show (`findControl`, `showControl`). |
| `ShowMe` | Under an answer, a "Show me “…”" button for each control it quotes that is on the screen now; pressed, the control is scrolled to and marked. A control that deletes is offered only when the question was about deleting. |
| `lockPage` | Holds the page still behind something that covers it. |

## Using it

It is a workspace of this repository (`npm run build -w chat-kit`; React 18 or later is a peer dependency). Load its stylesheet before the app's own, and give it the app's settings once, around the app:

```tsx
import 'chat-kit/style.css';   // before the app's own styles
import './app.css';
import { ChatKit, ChatButton, ChatFrame, useChatFrame, askBox, askText, SendButton } from 'chat-kit';

<ChatKit words={t} mark={<Logo />} storageKey="myapp.chat-button" bubbleHome={path => (path === '/pricing' ? { side: 'left', bottom: 96 } : { side: 'right', bottom: 96 })}>
  <App />
</ChatKit>
```

Every setting has a default, so `<ChatKit>` can be left out: the words are then English and the button carries a star.

| Setting | What it is |
|---|---|
| `words(english, values)` | The chat's own few words ("Ask", "Send", "Stop", "Show me “{control}”") in the app's language: the app's translation function, called with the English text. |
| `mark` | Drawn beside another person's name in a conversation between people. |
| `buttonIcon` | Drawn in the round button. |
| `storageKey` | Where the place a person dragged the button to is kept (localStorage). |
| `bubbleHome(pathname)` | Where the button rests on a page until it is moved. |

## Look

Every colour, size and shadow is a CSS variable. Set the ones you want on `:root` after `style.css`, and again under your dark theme's selector:

```css
:root { --ck-accent: #0f766e; --ck-accent-soft: #ecfdf5; --ck-radius: 1rem; --ck-panel-top: 4rem; }
[data-theme='dark'] { --ck-accent: #5eead4; --ck-surface: #1f2937; --ck-text: #f3f4f6; }
```

`--ck-font`, `--ck-text`, `--ck-text-muted`, `--ck-button-text`, `--ck-surface`, `--ck-surface-muted`, `--ck-button-bg`, `--ck-hover`, `--ck-border`, `--ck-accent`, `--ck-accent-hover`, `--ck-on-accent`, `--ck-accent-soft`, `--ck-accent-soft-hover`, `--ck-accent-line`, `--ck-focus-line`, `--ck-accent-ring`, `--ck-accent-text`, `--ck-stop`, `--ck-stop-hover`, `--ck-on-stop`, `--ck-dot`, `--ck-disabled`, `--ck-disabled-text`, `--ck-radius`, `--ck-panel-width`, `--ck-panel-top`, `--ck-panel-shadow`, `--ck-button-shadow`, `--ck-button-shadow-hover`, `--ck-highlight`, `--ck-highlight-halo`, `--ck-highlight-fade`, `--ck-z`, `--ck-motion`.

Each part is one class (`ck-panel`, `ck-button`, `ck-ask`, `ck-send`, `ck-user`, `ck-md`, …). A part that takes `className` adds yours to it, and since `style.css` is loaded first, your class wins where the two disagree. For a different layout (a side panel instead of a button), use the parts on their own: the frame's hook, the box and the answers keep their behaviour in any arrangement. The phone width is 640 pixels, in `style.css` and `PHONE` alike.

## The screen, in the app's words

`readControls(appWords(dictionary, english), rules)` tells a model what a person sees without sending what is theirs: a control's words are said only when they are one of the app's own strings (or a pattern of one, "Show documents (2)"), and otherwise the control is said by its kind alone. The app's `rules` say which links are its records (told by kind, never by their words), which button is the main one and which delete; by default the classes `chat-main` and `chat-erases` say so. The chat's own panel is never part of the screen.

## What stays in the app

The conversation and its state, what is sent to a model and how, the tools and what they may touch, the sources under an answer, a proposal the person confirms, and every word of the app's own. Spine's are in `web/src/components/` (`ChatPanel`, `ChatProvider`, `SharedChat`, `spine-chat.tsx`) and `core/src/chat/`.

## Licence

AGPL-3.0-only, as the rest of this repository, until its owner decides otherwise for this package.
