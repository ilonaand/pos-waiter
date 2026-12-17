'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DataAssistant, DataChatFrame } from '@gdmn/data-chat/react';
import {
  applyDataPageTool,
  clipChatText,
  type ChatMessage,
  type DataChatContext,
  type DataChatHistoryAdapter,
  type DataChatTransport,
  type DataChatToolHost,
  type DataChatEvent,
} from '@gdmn/data-chat';
import { filterFromControls, type GridPreferences } from '@gdmn/data-ui';
import type { DataPageAssistantBinding } from '@gdmn/data-ui/react';
import { Button } from '@gdmn/ui';
import '@gdmn/data-chat/styles.css';

export function StandaloneDataAssistant({
  binding,
  pageId,
}: {
  binding: DataPageAssistantBinding;
  pageId: string;
}) {
  const url = '/api/data/' + encodeURIComponent(pageId) + '/chat';
  const [status, setStatus] = useState<{
    available: boolean;
    anonymous: boolean;
    applicationId: string;
    actorKey: string;
  }>();
  const [failed, setFailed] = useState(false),
    [width, setWidth] = useState(400);
  const latest = useRef(binding),
    conversation = useRef<string | undefined>(undefined);
  latest.current = binding;
  const ru = binding.locale.startsWith('ru');
  useEffect(() => {
    const abort = new AbortController();
    setStatus(undefined);
    setFailed(false);
    conversation.current = undefined;
    void fetch(url, { signal: abort.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw Error('unavailable');
        return response.json();
      })
      .then((value) => {
        if (!abort.signal.aborted) setStatus(value);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [url, binding.key]);
  const context: DataChatContext = {
    key: binding.key + ':' + (status?.actorKey ?? ''),
    applicationId: status?.applicationId ?? '',
    pageId,
    entityName: `${binding.definition.entity.namespace}:${binding.definition.entity.name}`,
    locale: binding.locale,
    metadata: binding.definition.entity,
    query: binding.query,
    selectedIds: binding.selectedIds,
    lockedScope: binding.scope,
    record: binding.draft
      ? {
          id: binding.draft.value._id,
          draft: binding.draft.value,
          editableFields: binding.draft.editable
            ? ((binding.draft.value._id
                ? binding.definition.operations?.updateFields
                : binding.definition.operations?.createFields) ?? [])
            : [],
        }
      : undefined,
    capabilities: {
      read: true,
      write: binding.capabilities.edit,
      editDraft: !!binding.draft?.editable,
    },
  };
  const currentKey = useRef(context.key);
  currentKey.current = context.key;
  function state() {
    const value = latest.current;
    return {
      scope: value.scope,
      locale: value.locale,
      selectedIds: value.selectedIds,
      query: value.query,
      record: value.draft
        ? {
            id: value.draft.value._id,
            draft: value.draft.value,
            editable: value.draft.editable,
          }
        : undefined,
    };
  }
  async function post(body: Record<string, unknown>, signal: AbortSignal) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        ...body,
        conversationId: conversation.current,
        state: state(),
      }),
    });
    if (!response.ok)
      throw Error(
        ru
          ? 'Не удалось выполнить запрос. Проверьте текущие права и настройки чата.'
          : 'Could not complete the request. Check current rights and chat configuration.'
      );
    return response;
  }
  const services = useMemo(() => {
    const key = context.key;
    const anonymousKey = 'data-chat:' + key;
    const history: DataChatHistoryAdapter = {
      async load(_, signal) {
        const response = await post({ operation: 'history' }, signal),
          result = await response.json();
        conversation.current = result.conversationId;
        return status?.anonymous
          ? JSON.parse(sessionStorage.getItem(anonymousKey) ?? '[]')
          : result.messages;
      },
      async append(_, messages) {
        if (!status?.anonymous || key !== currentKey.current) return;
        const next = [
          ...JSON.parse(sessionStorage.getItem(anonymousKey) ?? '[]'),
          ...messages,
        ].slice(-40);
        while (
          new TextEncoder().encode(JSON.stringify(next)).length >
          96 * 1024
        )
          next.shift();
        sessionStorage.setItem(anonymousKey, JSON.stringify(next));
      },
      async clear(_, signal) {
        await post({ operation: 'clear' }, signal);
        if (status?.anonymous) sessionStorage.removeItem(anonymousKey);
      },
    };
    const transport: DataChatTransport = {
      async *stream(request, signal) {
        const user = [...request.messages]
          .reverse()
          .find((message) => message.role === 'user');
        const response = await post(
          {
            operation: 'turn',
            turnId: request.turnId,
            message: user?.content,
            history: status?.anonymous
              ? request.messages
                  .filter((message) => message !== user)
                  .filter(
                    (message) =>
                      message.role === 'user' || message.role === 'assistant'
                  )
                  .slice(-20)
                  .map((message) => ({
                    role: message.role,
                    content: clipChatText(message.content, 16 * 1024),
                    timestamp: message.timestamp,
                  }))
              : undefined,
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
      isCurrent: (scope) => scope.key === currentKey.current,
      async execute(call, _, signal) {
        if (key !== currentKey.current)
          throw Error('data_chat_context_changed');
        const value = latest.current;
        if (call.name === 'select_data_record') {
          value.select(String((call.arguments as { id: string }).id));
          return { ok: true };
        }
        if (call.name === 'refresh_data_page') {
          value.actions.invalidate();
          return { ok: true };
        }
        if (call.name === 'confirm_operation') {
          const confirmed = window.confirm(
            value.locale.startsWith('ru')
              ? 'Удалить выбранные записи?'
              : 'Delete the selected records?'
          );
          const response = await post(
            {
              operation: confirmed ? 'confirm' : 'cancelConfirmation',
              token: (call.arguments as { token: string }).token,
            },
            signal
          );
          value.actions.invalidate();
          return response.json();
        }
        return (
          (await applyDataPageTool(call.name, call.arguments, {
            entityName: `${value.definition.entity.namespace}:${value.definition.entity.name}`,
            filter: (filter) => value.filter(filterFromControls(filter)),
            locate: async () => {
              throw Error('data_chat_unvalidated_action');
            },
            navigate: async (navigation) => {
              if (navigation.pageSize)
                await value.preferences({
                  pageSize: navigation.pageSize as GridPreferences['pageSize'],
                });
              value.actions.patchQuery(
                {
                  pageNumber: navigation.pageNumber
                    ? navigation.pageNumber - 1
                    : Math.max(
                        0,
                        value.query.page + (navigation.pageDifference ?? 0)
                      ),
                },
                value.pane
              );
            },
            columns: (columnSettings) =>
              value.preferences({
                columnSettings:
                  columnSettings as GridPreferences['columnSettings'],
              }),
            sort: (sort) => {
              const sortTerms = Object.entries(sort ?? {}).map(
                ([field, direction]) => ({
                  field,
                  direction:
                    direction === 1 ? ('asc' as const) : ('desc' as const),
                })
              );
              return value.preferences({ sort: sortTerms[0], sortTerms });
            },
            openEntity: async () => {
              throw Error('data_chat_unvalidated_action');
            },
            draft: value.draft?.editable
              ? {
                  editableFields:
                    (value.draft.value._id
                      ? value.definition.operations?.updateFields
                      : value.definition.operations?.createFields) ?? [],
                  apply: value.draft.apply,
                }
              : undefined,
          })) ?? { ok: false }
        );
      },
    };
    return { history, transport, tools };
  }, [context.key, status?.anonymous]);
  if (!binding.open) return null;
  if (!status?.available)
    return (
      <DataChatFrame locale={binding.locale}>
        <div
          className="p-3"
          role="status"
        >
          <Button
            type="button"
            onClick={() => binding.actions.setChatOpen(false)}
          >
            {ru ? 'Закрыть чат' : 'Close chat'}
          </Button>
          <p>
            {status || failed
              ? ru
                ? 'Настройте DATA_CHAT_BASE_URL, DATA_CHAT_API_KEY и DATA_CHAT_MODEL на сервере приложения. Для публичного приложения также требуется DATA_CHAT_ALLOW_PUBLIC=true.'
                : 'Configure DATA_CHAT_BASE_URL, DATA_CHAT_API_KEY and DATA_CHAT_MODEL on this app’s server. Public apps also require DATA_CHAT_ALLOW_PUBLIC=true.'
              : ru
                ? 'Загрузка…'
                : 'Loading…'}
          </p>
        </div>
      </DataChatFrame>
    );
  return (
    <DataChatFrame
      chatWidth={width}
      locale={binding.locale}
    >
      <Button
        type="button"
        size="small"
        onClick={() => binding.actions.setChatOpen(false)}
      >
        {ru ? 'Закрыть чат' : 'Close chat'}
      </Button>
      <div className="standalone-data-chat-body">
        <DataAssistant
          fillContainer
          context={context}
          {...services}
          chatWidth={width}
          onResize={setWidth}
          maxRounds={1}
        />
      </div>
    </DataChatFrame>
  );
}
