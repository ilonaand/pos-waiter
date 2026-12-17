'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  RightsAssistant,
  rightsAssistantSelection,
  type RightsScreenContext,
} from '@gdmn/user-rights/react';
import { DataAssistant } from '@gdmn/data-chat/react';
import {
  DataChatAdmissionError,
  type DataChatContext,
  type DataChatEvent,
  type DataChatHistoryAdapter,
  type DataChatTransport,
  type DataChatToolHost,
} from '@gdmn/data-chat';
import type { RightsAdminAdapter } from '@gdmn/user-rights';
import '@gdmn/data-chat/styles.css';
const url = '/api/user-rights/chat';
export function StandaloneRightsAssistant({
  context,
  adapter,
}: {
  context: RightsScreenContext;
  adapter: RightsAdminAdapter;
}) {
  const [status, setStatus] = useState<{
    available: boolean;
    applicationId: string;
    actorKey: string;
  }>();
  const selection = rightsAssistantSelection(context);
  // Visible-table summaries describe the current UI; administrator admission remains server-owned.
  const state = selection;
  const latest = useRef(state),
    conversation = useRef<string | undefined>(undefined);
  latest.current = state;
  const key = JSON.stringify(state) + ':' + (status?.actorKey ?? ''),
    active = useRef(key);
  active.current = key;
  const ru = context.locale.startsWith('ru');
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error('unavailable');
        return response.json();
      })
      .then(setStatus)
      .catch(() => {
        if (!controller.signal.aborted)
          setStatus({ available: false, applicationId: '', actorKey: '' });
      });
    return () => controller.abort();
  }, []);
  const services = useMemo(() => {
    conversation.current = undefined;
    async function post(body: object, signal: AbortSignal) {
      const response = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...body,
          selection: latest.current,
          locale: context.locale,
          conversationId: conversation.current,
        }),
      });
      if (!response.ok)
        throw new DataChatAdmissionError(
          ru
            ? 'Запрос не выполнен. Проверьте текущие права, выбранную роль и настройки чата.'
            : 'Request failed. Check current rights, the selected role and chat configuration.'
        );
      return response;
    }
    const history: DataChatHistoryAdapter = {
      async load(_, signal) {
        const value = await (
          await post({ operation: 'history' }, signal)
        ).json();
        conversation.current = value.conversationId;
        return value.messages;
      },
      async append() {},
      async clear(_, signal) {
        await post({ operation: 'clear' }, signal);
      },
    };
    const transport: DataChatTransport = {
      async *stream(input, signal) {
        const response = await post(
          {
            operation: 'turn',
            turnId: input.turnId,
            message: [...input.messages]
              .reverse()
              .find((message) => message.role === 'user')?.content,
          },
          signal
        );
        const reader = response.body!.getReader(),
          decoder = new TextDecoder();
        let buffer = '',
          bytes = 0;
        try {
          for (;;) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > 2 * 1024 * 1024)
              throw Error('data_chat_response_limit');
            buffer += decoder.decode(value, { stream: true });
            if (new TextEncoder().encode(buffer).length > 128 * 1024)
              throw Error('data_chat_event_limit');
            for (;;) {
              const end = buffer.indexOf('\n');
              if (end < 0) break;
              const event = JSON.parse(buffer.slice(0, end)) as DataChatEvent;
              buffer = buffer.slice(end + 1);
              yield event;
            }
          }
          if (buffer.trim()) throw Error('data_chat_incomplete');
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      },
    };
    const tools: DataChatToolHost = {
      isCurrent: (scope) => scope.key === active.current,
      async execute(call, _, signal) {
        if (key !== active.current || call.name !== 'confirm_operation')
          throw Error('data_chat_context_changed');
        const args = call.arguments as { token: string; question: string };
        const confirm = window.confirm(args.question);
        const result = await (
          await post(
            {
              operation: confirm ? 'confirm' : 'cancelConfirmation',
              token: args.token,
            },
            signal
          )
        ).json();
        if (key === active.current && confirm)
          context.setSnapshot(await adapter.load());
        return result;
      },
    };
    return { history, transport, tools };
  }, [key, context.locale]);
  const scope: DataChatContext = {
    key,
    applicationId: status?.applicationId ?? '',
    pageId: 'user-rights',
    entityName: 'starter:Role',
    locale: context.locale,
    metadata: {},
    selectedIds: [],
    capabilities: { read: true, write: true },
  };
  return (
    <RightsAssistant
      context={context}
      renderChat={({ open, width, onResize }) =>
        !open ? null : status?.available ? (
          <div className="standalone-data-chat">
            <DataAssistant
              context={scope}
              {...services}
              open={open}
              maxRounds={1}
              fillContainer
              chatWidth={width}
              onResize={onResize}
            />
          </div>
        ) : (
          <p
            role="status"
            className="p-3"
          >
            {ru
              ? 'Настройте на сервере DATA_CHAT_BASE_URL, DATA_CHAT_API_KEY и DATA_CHAT_MODEL, чтобы включить помощника.'
              : 'Configure DATA_CHAT_BASE_URL, DATA_CHAT_API_KEY and DATA_CHAT_MODEL on the server to enable the assistant.'}
          </p>
        )
      }
    />
  );
}
