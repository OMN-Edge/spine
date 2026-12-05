/** The assistant: questions, conversations, attachments and the changes it proposes. */
import { appFetch } from '../core/client';
import { ApiError, apiError, path, req, post, del, readReplyStream } from './http';
import type { ProposedCall, ChatReply, ChatStreamHandlers, ConversationSummary, AttachedFile, StoredMessage } from './types';

export const chatApi = {
  chat: {
    status: () => req<{ enabled: boolean }>('/api/chat/status'),
    /**
     * In a conversation, or in a new one when `conversationId` is null; the server keeps both sides, once it has an answer.
     * The reply arrives as lines (steps, pieces of the answer, then the whole reply), so the page can show it as it is written.
     * Refusals before the first byte are ordinary errors; a failure after it comes as an `error` line.
     */
    ask: (question: string, conversationId: string | null, screen: Record<string, unknown> | undefined, handlers: ChatStreamHandlers, signal?: AbortSignal, language?: string): Promise<ChatReply> =>
      readReplyStream<ChatReply>('/api/chat', { question, conversation_id: conversationId ?? undefined, screen, language, stream: true }, handlers, signal),
    conversations: () => req<ConversationSummary[]>('/api/chat/conversations'),
    conversation: (id: string) => req<ConversationSummary & { messages: StoredMessage[] }>(path`/api/chat/conversations/${id}`),
    unread: () => req<{ count: number }>('/api/chat/unread'),
    /** Attach files: the ordinary upload, tied to a conversation (a new one if none is named), which then hears what happens to them. */
    attach: async (files: File[], conversationId: string | null, scan?: { originals: File[] }): Promise<{ conversation: { id: string; title: string }; files: AttachedFile[] }> => {
      const form = new FormData();
      // The conversation goes first: the server reads it before the first file arrives.
      if (conversationId) form.append('conversation_id', conversationId);
      for (const file of files) form.append('files', file, file.name);
      // A scanned document: the files are its pages, and the photos as taken follow as `originals`.
      for (const file of scan?.originals ?? []) form.append('originals', file, file.name);
      const res = await appFetch(scan ? '/api/chat/attachments?photos=1' : '/api/chat/attachments', { method: 'POST', body: form });
      if (!res.ok) throw await apiError(res);
      return res.json();
    },
    markRead: (id: string) => post<{ ok: boolean }>(path`/api/chat/conversations/${id}/read`, undefined),
    /** A question about Spine itself, answered with the fixed text (no model), in the conversation named or in Getting started. */
    help: (topic: string, conversationId: string | null) =>
      post<{ conversation: { id: string; title: string; origin: ConversationSummary['origin'] } }>('/api/chat/help', { topic, conversation_id: conversationId }),
    deleteConversation: (id: string) => del<{ ok: boolean }>(path`/api/chat/conversations/${id}`),
    deleteAllConversations: () => del<{ removed: number }>('/api/chat/conversations'),
    /**
     * Confirm: sends one request a proposal carries. Only the shapes the chat prepares are run, whatever a reply says, so a
     * proposal can reach nothing but the routes it is meant to.
     */
    run: <T = unknown>(call: ProposedCall) => {
      const allowed =
        (call.method === 'PATCH' && /^\/api\/documents\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && (call.path === '/api/document-links' || call.path === '/api/document-links/state')) ||
        (call.method === 'POST' && /^\/api\/source-files\/[\w-]{1,64}\/(grouping\/confirm|ai-reading|regroup\/analyze|extract)$/.test(call.path)) ||
        (call.method === 'POST' && /^\/api\/pages\/[\w-]{1,64}\/(move|rotate)$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/pages\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && /^\/api\/doctors\/[\w-]{1,64}\/merge$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/doctors\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && (call.path === '/api/measurements/merge' || call.path === '/api/measurements/rename')) ||
        (call.method === 'DELETE' && /^\/api\/share-links\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/share-links\/[\w-]{1,64}$/.test(call.path)) ||
        (call.method === 'POST' && /^\/api\/tags\/\d{1,12}\/merge$/.test(call.path)) ||
        (call.method === 'PATCH' && /^\/api\/tags\/\d{1,12}$/.test(call.path)) ||
        (call.method === 'POST' && call.path === '/api/providers/rename');
      if (!allowed) return Promise.reject(new ApiError('not a change the chat can make', 400));
      return req<T>(call.path, { method: call.method, ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}) });
    },
  },
};
