import fs from 'node:fs';
import path from 'node:path';
import { MailerConfigError, type Mailer, type MailerConfig } from '../types.js';

/**
 * For a test copy of Spine on one's own machine (docs/integrations.md, "Testing an app"): each message is written as one line of
 * JSON to a file instead of being sent, so a developer reads the code or the link there, and a check reads it the same way. The file is made
 * readable by its owner only, since a line may hold a sign-in code. Only a local instance may use it (config.ts refuses it otherwise).
 */
export function createOutboxMailer(config: MailerConfig): Mailer {
  const file = config.outbox;
  if (!file) throw new MailerConfigError('SPINE_MAILER=outbox needs the file to write to');
  return {
    enabled: true,
    async send(message) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const line = JSON.stringify({ at: new Date().toISOString(), to: message.to, subject: message.subject, text: message.text, html: message.html ?? null }) + '\n';
      // Not through a link (someone else's file in a shared directory), and readable by its owner alone even when it was there before.
      const handle = await fs.promises.open(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
      try { await handle.chmod(0o600); await handle.appendFile(line); } finally { await handle.close(); }
    },
  };
}
