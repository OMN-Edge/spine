import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { HEALTH_CONSENT_VERSION, TERMS_VERSION } from '../consent.js';
import recorded from './legal-texts.json';

/**
 * Habits the reviews of 2026-10-26 had to enforce by hand (CONTRIBUTING.md, "Keeping what we say true"), as checks: each one failed on a
 * fault that was really there. They are heuristics with a short, reasoned list of what they let through; a new entry is a decision.
 */
const repo = path.resolve(__dirname, '../../..');
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20 })
  .split('\n').filter(f => f && fs.existsSync(path.join(repo, f)));
const read = (f: string) => fs.readFileSync(path.join(repo, f), 'utf8');

describe('the texts people agree to', () => {
  it('cannot change without their version being raised and recorded', () => {
    // The hashes are of docs/legal/*.md; changing a text means raising its version in consent.ts, then updating legal-texts.json with
    // the new version and hash. A text and a version that disagree with this record fail here, so neither moves alone.
    expect(recorded.versions).toEqual({ HEALTH: HEALTH_CONSENT_VERSION, TERMS: TERMS_VERSION });
    for (const [name, entry] of Object.entries(recorded.texts)) {
      const sha = createHash('sha256').update(read(`docs/legal/${name}.md`)).digest('hex');
      expect(sha, `docs/legal/${name}.md changed: raise ${entry.consent === 'HEALTH' ? 'HEALTH_CONSENT_VERSION' : 'TERMS_VERSION'} in consent.ts and record the new version and hash in legal-texts.json`).toBe(entry.sha256);
    }
  });
});

describe('the legal texts', () => {
  it('name no payment provider but the one the service sells through', () => {
    for (const name of ['refunds', 'privacy', 'terms']) expect(read(`docs/legal/${name}.md`)).not.toMatch(/paddle/i);
  });
});

describe('documents', () => {
  it('cite no line numbers (they go stale with the next edit)', () => {
    const docs = files.filter(f => f.endsWith('.md') && (!f.includes('/') || f.startsWith('docs/')) && f !== 'docs/sidecar.md' && !f.startsWith('Spine Functional'));
    const cited = docs.flatMap(d => [...read(d).matchAll(/`[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|js|sh|conf|yaml):\d[\d,-]*`/g)].map(m => `${d}: ${m[0]}`));
    expect(cited).toEqual([]);
  });
});

describe('screen text', () => {
  // Every screen string that says something about "the server", reviewed: each is about a switch the operator sets, the mailer or the
  // trust anchors, which really are the server's. The records are on the device, so a new string that says the server does something with
  // them is the fault this list exists to stop. Add a string here only after checking it against where the code runs.
  const REVIEWED = new Set<string>([
    // The developer page: an app's own server, and an MCP server (the protocol's word), not Spine's.
    'A person at Spine checks it and opens it. You get the app’s id, and a secret for an app that runs on a server.',
    // The app's own server, where its key file goes (ClinicApps.tsx).
    'They are made here, on this device. Spine is sent only their public halves; the private halves are in the key file, for the app’s server.',
    'The same documentation as an MCP server, for a coding assistant: it lists the routes, explains one, and reads or searches the guides. It only reads documentation and needs no key.',
    // A clinic's app's own server, not Spine's: where the app keeps the secret Spine gave it (ClinicApps.tsx, docs/integrations.md).
    'Keep it on the app’s server as you keep its other secrets. Spine keeps only its hash.',
    'It runs on a server and can keep a secret',
    // Stage 10: the account's page names what the accounts database holds, which is the server's; a request to support is sealed on the device and the server carries bytes.
    "What the server holds about this account. Its documents are on its own devices: nobody here can see them.",
    "Sealed for Spine’s support. The server cannot read it.",
    "It reads what the server holds about this account, and this conversation. Never a document.",
  "Switched off on this server",
  "This server does not send page images to the model, so a scan with no text layer stays empty. The operator can turn that on (see the setup guide); until then the scan itself is the only record of the page.",
  "{name} was not added: a photo can only be read by sending it to the AI model, and that is switched off on this server. A scanning app that saves a PDF works without it.",
  "No linked documents. Looking for links is switched off on this server; you can still add one.",
  "Asking questions is switched off on this server.",
  "Each question sends your words, the conversation so far, and the summaries, notes, results, details and doctors of the matching documents (and the text of a few pages when the assistant reads them) to the AI model this server uses. Your conversations are kept in your archive, in History, until you delete them.",
  "No email is set up on this server, so requests are not emailed. They wait on this page.",
  "A photo has to be read by the AI model, which is switched off on this server.",
  "Pages with no text and photos are not sent anywhere: they are not read, because sending images is switched off on this server.",
  "Pages from a camera have no text, so they can only be read here if image reading or local OCR is switched on for this server. A scanning app that saves a PDF works without either.",
  "The certificates in the file lead to an authority this server trusts",
  // The account page where the instance has no relay (web/src/components/YourData.tsx): the server gives a device no relay settings, so no
  // model call can be made at all (core/src/llm/index.ts, modelCallsPossible).
  "No AI model is set up on this server, so nothing in your records is sent to one.",
  // The front page and the page on protection (web/src/pages/Landing.tsx, Protection.tsx): what the server holds of a record, which is sealed
  // pieces it cannot open (README.md, SECURITY.md P7 and the share row under "Principles", M-34, M-36).
  "A share link covers what you pick: everything, a tag, a few documents or a date range. It ends when you say, you can revoke it at any time, and the server never holds a key that opens it.",
  "The server",
  "On the server",
  // The page on protection (web/src/pages/Protection.tsx): the master password stays on the device and the server is given only a value derived
  // from it to sign in, which opens nothing (SECURITY.md M-34; ARCHITECTURE.md, "sign-in on a value the browser derives from the master password").
  "Once your records are set up, your password never leaves your device. The key is made from it there, and to sign you in the server is given only something worked out from it, which does not open your records.",
  // The page that says how to check the app (web/src/pages/Trust.tsx): the records are sealed on the device before the server keeps them (M-34),
  // and what the server can see is the privacy notice's section on hosting.
  "Spine runs in your browser, and your records are encrypted there before the server keeps anything. So the question that matters is whether the app your browser received is the published, open-source one. This page explains how anyone can check.",
  "What the server can and cannot see is in the {link}.",
  // Spine's own help (core/src/help.ts): the server holds sealed pieces only (M-34, M-36); the part of an address after # is not sent in a
  // request, which is where a share's key is (M-36); and what reaches a model goes through the relay, which stores and logs none of it (M-35).
  "Your records are locked on this device with a key made from your password. The server keeps them only in that locked form and cannot open them.",
  "The key that opens a link is in the address itself, after the # sign, which a browser never sends to the server. So only someone who has the whole link can read it. A link that waits for your approval has no key in its address: your device seals the key to each browser you approve.",
  "Some things need an AI model: reading a document, translating it, finding the documents connected to it, and answering questions here. For those, the text goes to the AI model this server uses (and, when this server reads scans with AI, the picture of a scanned page), through a relay that does not store or log it.",
  // The page on security in every release (SecurityChecks.tsx): each checked against SECURITY.md M-34 to M-37, S-37, S-39, S-42, P8,
  // S-24, the CI workflow (check:app looks through the server's files for record text) and the release workflow.
  "The whole app runs in Chrome against a real server, and the server’s files are searched for any record that could be read.",
  "Records are encrypted with keys the server never has, and passwords and recovery codes are stored with slow, salted hashes.",
  "Key substitution by a dishonest server",
  "Keys between people travel through a one-time code, so the server cannot slip in a key of its own.",
  "Your device refuses key settings weaker than a fixed floor or than it saw before, whatever the server says.",
  "Every query takes values as data, never as code, and the server runs no program on your files.",
  "Server-side request forgery (SSRF)",
  "The server never fetches an address a user supplies.",
  // The developers' page (web/src/pages/Developers.tsx): the server here is the clinic app's own, not Spine's: an app that has one is given a
  // secret, and one that runs only in a browser or on a phone is not (docs/integrations.md, "Registering the app, and its keys").
  "You get the app’s id, and a secret for an app that runs on a server.",
  // The same page's addresses a clinic app's own server asks for patients' key shares from (docs/clinic-backbone.md, step 11): the app's server, not Spine's.
  "Server addresses",
  "Set the server’s addresses",
  "The server’s addresses",
]);
  it('says "the server" only where it was checked to be the server', () => {
    const english = Object.keys(JSON.parse(read('web/src/i18n/ro.json')) as Record<string, string>);
    const unreviewed = english.filter(s => /\bserver\b/i.test(s) && !REVIEWED.has(s));
    expect(unreviewed).toEqual([]);
  });
});

describe('code', () => {
  const src = files.filter(f => /\.(ts|tsx|mjs)$/.test(f) && /^(core|server|web)\/(src|scripts)\//.test(f) && !f.endsWith('.d.ts'));
  const isTest = (f: string) => /__tests__|\.test\.|\/testing\/|__integration__|\.it\.ts/.test(f);
  const prod = src.filter(f => !isTest(f));
  // Comments are cut out first: a function named only in a comment is still called by nothing.
  const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const text = new Map(src.map(f => [f, code(read(f))]));

  // Exports that production code never refers to, not even in their own file. These are the functions a test calls and nothing else does;
  // a function that must run at start and has no caller is exactly this (resumeStalledJobs was one for a long time). Each one below is
  // on purpose: a helper for tests, or an entry point for tests that wait for the work.
  const TEST_ONLY = new Set([
    'resetEmbedder', 'resetAiReadings', 'resetChatLlm', 'resetParser', 'resetRegroupJobs', 'resetServerClock', 'resetMailer', 'resetFairUse', 'resetCatalog', 'resetWatch', 'resetRenewals', 'resetConfirmations', // between tests
    'settleLinking', 'settleSync', 'readUpload', // the same work as the started one, waiting for it
    'createStore', 'hasStoreFactory', 'currentClockOffset', 'useNodeTools', 'asPlugin', 'SLICE_BUILT', 'SLICE_NEVER', 'isListed', 'isBlank', // test setup and contract suites
    'base32Decode', 'newRecoveryKey', 'groundSnippet', // pure helpers with their own tests
    'openSync', 'closeSync', 'readSync', // the in-memory filesystem's Node-shaped surface
    'NOTICE_TITLES', // marks strings for the translation dictionaries only
    'TOOL_KINDS', 'ENTRYPOINTS', 'RECORD_TABLES', // lists that a test holds the code to (every chat tool is read or action; every process is started; a user's deletion empties every replicated table)
    'openWasm', // the WebAssembly driver as a factory, for the suite that runs on it
    'forgetRates', // forgets the National Bank's rates kept for an hour, so a test that scripts the bank's file starts without the last one
      ]);
  it('has no production export that nothing refers to, except the listed test helpers', () => {
    const exported = /^export\s+(?:async\s+)?(?:function\*?|const|class|let|enum)\s+([A-Za-z_$][\w$]*)/gm;
    const loose: string[] = [];
    for (const f of prod) {
      for (const m of text.get(f)!.matchAll(exported)) {
        const name = m[1]!;
        if (TEST_ONLY.has(name)) continue;
        const re = new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`);
        const own = text.get(f)!.match(new RegExp(re.source, 'g'))!.length;
        if (own <= 1 && !prod.some(g => g !== f && re.test(text.get(g)!))) loose.push(`${f}: ${name}`);
      }
    }
    expect(loose).toEqual([]);
  });

  // docs/design.md: the lightest grey for words is gray-500 (4.5:1 on the page's ground in both themes). The next lighter one measured
  // 2.7:1, below what a control's outline needs too, so none lighter is on a screen at all and the rule has no list of exceptions to keep:
  // a control that cannot be used is the same colour at half strength, not a paler grey.
  it('colours nothing on a screen with a grey lighter than the floor', () => {
    const light = prod.filter(f => /^web\/src\/.*\.tsx$/.test(f) && /\btext-gray-[1-4]00\b/.test(read(f)));
    expect(light).toEqual([]);
  });

  // docs/design.md: a screen names a colour of the palette (web/palette.js), never one of its own, so both themes come from one file. The
  // files let through draw what is one colour in any theme: the frame over a photo (CornerEditor), a code's black on white and the ink on a
  // highlighter (PublicDrawings), and the look of a code on the drawn desk sign (PracticeDrawings).
  it('writes no colour of its own on a screen', () => {
    const allowed = ['web/src/scan/CornerEditor.tsx', 'web/src/components/PublicDrawings.tsx', 'web/src/components/PracticeDrawings.tsx'];
    const own = prod.filter(f => /^web\/src\/.*\.tsx$/.test(f) && !allowed.includes(f)
      && /['"`]#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?['"`]|\b[a-z]+-\[(?:#|rgb)/.test(read(f)));
    expect(own).toEqual([]);
  });

  it('declares no runtime dependency that nothing in its package names', () => {
    const unused: string[] = [];
    for (const ws of ['core', 'server', 'web']) {
      const pkg = JSON.parse(read(`${ws}/package.json`)) as { dependencies?: Record<string, string> };
      const own = files.filter(f => f.startsWith(`${ws}/`) && !f.endsWith('lock.json') && f !== `${ws}/package.json`);
      const blob = own.map(f => { try { return read(f); } catch { return ''; } }).join('\n');
      for (const dep of Object.keys(pkg.dependencies ?? {})) if (!blob.includes(dep)) unused.push(`${ws}: ${dep}`);
    }
    expect(unused).toEqual([]);
  });
});
