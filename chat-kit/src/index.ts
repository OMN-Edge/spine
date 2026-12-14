/**
 * chat-kit: a chat for a web app. The parts (`frame`), the button's place on a phone (`bubble`), the answer's Markdown, "Show me", and the settings an
 * app gives (`ChatKit`). Reading the screen is `chat-kit/screen`, with no framework. The look is `chat-kit/style.css` (README.md, "Look").
 */
export { ChatKit, useChatKit, fillIn, BUBBLE_HOME, DEFAULTS, type ChatKitSettings, type BubblePlace } from './settings.js';
export { ChatButton, ChatFrame, useChatFrame, useSteppedAside, isField, PANEL_MS, PHONE, iconButton, Icon, ICONS, askBox, askText, sendsOn, useGrowingBox, SendButton, UserBubble, OtherMessage, WriteBox, Thinking } from './frame.js';
export { useBubble, useTuckedWhileReading, movedBubble, snapBubble, tuckAfter, DRAG_SLOP, STEPPED_ASIDE } from './bubble.js';
export { Markdown, inline } from './markdown.js';
export { blocksOf, type Block } from './markdown-blocks.js';
export { ShowMe } from './show-me.js';
export { lockPage } from './page-lock.js';
