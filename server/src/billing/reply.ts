import type { FastifyReply } from 'fastify';
import type { AdminReply } from 'billing-client/index.js';

/** An answer of billing's admin API sent to the operator's page as it came: its status and body, or a file with its type and name; never cached. */
export function sendAdminReply(reply: FastifyReply, answer: AdminReply, extra: Record<string, unknown> = {}): FastifyReply {
  reply.header('Cache-Control', answer.file ? 'private, no-store' : 'no-store');
  if (answer.file) {
    return reply.status(answer.status).header('Content-Type', answer.file.type).header('Content-Disposition', `${answer.file.disposition}; filename="${answer.file.name}"`).send(Buffer.from(answer.file.bytes));
  }
  const body = answer.status < 300 && answer.body && typeof answer.body === 'object' ? { ...(answer.body as Record<string, unknown>), ...extra } : answer.body;
  return reply.status(answer.status).send(body);
}
