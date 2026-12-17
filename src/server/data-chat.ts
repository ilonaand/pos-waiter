import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isAttrTypeDef } from '@gdmn/db-er';
import {
  ListQuerySchema,
  RelationScopeSchema,
  DataPageReadQuerySchema,
  GridPreferencesSchema,
  mergePreferences,
  validDataValue,
  publicDataRecord,
} from '@gdmn/data-ui';
import { filterFromControls } from '@gdmn/data-ui';
import {
  DATA_CHAT_TOOLS,
  DATA_PAGE_TOOL_NAMES,
  applyDataPageTool,
  boundedChatValue,
  runDataChatTurn,
  jsonBytes,
  type DataChatContext,
  type DataChatEvent,
  type DataChatToolCall,
  type DataChatToolOutcome,
  type ChatMessage,
} from '@gdmn/data-chat/server';
import { resolveDataContext } from './data-relations';
import {
  authorizedDefinition,
  listDataRecords,
  getDataRecord,
  saveDataRecord,
  removeDataRecord,
  checkReferenceValue,
} from './data-pages';
import { queryDataPage } from './data-page-query';
import { can, canAttribute, recordAccessFilter } from './permissions';
import { dataChatConfig, dataChatProvider } from './data-chat-provider';
import { chatScopeKey, storedChatHistory } from './data-chat-history';
import { AppError } from './errors';
import manifest from './manifest';

const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
const stateSchema = z
  .object({
    scope: RelationScopeSchema.optional(),
    locale: z.string().max(64).default('en'),
    selectedIds: z.array(objectId).max(100).default([]),
    query: ListQuerySchema.optional(),
    record: z
      .object({
        id: objectId.optional(),
        draft: z.record(z.string(), z.unknown()),
        editable: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();
const bodySchema = z
  .object({
    operation: z.enum([
      'turn',
      'history',
      'clear',
      'confirm',
      'cancelConfirmation',
    ]),
    conversationId: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    turnId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,80}$/)
      .optional(),
    message: z.string().min(1).max(16384).optional(),
    token: z.string().uuid().optional(),
    state: stateSchema,
    history: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: z.string().max(16384),
            timestamp: z.number(),
          })
          .strict()
      )
      .max(20)
      .optional(),
  })
  .strict();
type State = z.infer<typeof stateSchema>;
const anonymousPending = new Map<
  string,
  { token: string; call: DataChatToolCall; expires: number }
>();
const localized = (locale: string, code: string) => {
  const ru = locale.startsWith('ru');
  const pairs: Record<string, [string, string]> = {
    data_chat_budget: [
      'The turn reached its cost limit. Completed actions were retained.',
      'Достигнут предел стоимости запроса. Выполненные действия сохранены.',
    ],
    data_chat_cost_unknown: [
      'Provider cost is unknown. Configure this model’s input/output prices before automatic follow-up.',
      'Стоимость провайдера неизвестна. Укажите цены входных и выходных токенов этой модели для автоматического продолжения.',
    ],
    data_chat_configuration: [
      'Configure DATA_CHAT_BASE_URL, DATA_CHAT_API_KEY and DATA_CHAT_MODEL on this app’s server.',
      'Настройте DATA_CHAT_BASE_URL, DATA_CHAT_API_KEY и DATA_CHAT_MODEL на сервере приложения.',
    ],
    forbidden: [
      'Your current rights do not allow this action.',
      'Ваши текущие права не разрешают это действие.',
    ],
  };
  return (pairs[code] ?? [
    'Could not complete the data request. Completed actions and draft were retained.',
    'Не удалось завершить запрос к данным. Выполненные действия и черновик сохранены.',
  ])[ru ? 1 : 0];
};
function publicProfile(
  user: Awaited<ReturnType<typeof resolveDataContext>>['user']
) {
  return !('context' in user);
}
function policy(user: Awaited<ReturnType<typeof resolveDataContext>>['user']) {
  return chatScopeKey(user);
}
async function contextFor(id: string, state: State) {
  const context = await resolveDataContext(id, false, state.scope);
  const definition = authorizedDefinition(context.page, context.user);
  const writable =
    (state.record?.id
      ? definition.operations?.updateFields
      : definition.operations?.createFields) ?? [];
  const editableFields = writable.filter((field) => {
    const attr = definition.entity.attributes[field];
    return (
      field !== '_id' &&
      !(
        context.relation?.binding.mode === 'detail-ref-master' &&
        field === context.relation.binding.masterLinkField
      ) &&
      isAttrTypeDef(attr) &&
      !attr.readonly &&
      attr.visibility !== 'private' &&
      canAttribute(context.user, 'write', context.entity, field)
    );
  });
  let recordWritable =
    can(context.user, 'write', context.entity) &&
    (state.record?.id
      ? definition.operations?.update !== false
      : definition.operations?.create !== false &&
        (!context.relation || context.relation.canRelate));
  if (state.record?.id) {
    await getDataRecord(id, state.record.id, state.scope);
    // ACL predicates are server-owned and must not enter the guarded model's author-query parser.
    recordWritable &&= !!(await context.db.connection.models[
      context.entity
    ]!.exists({
      $and: [
        context.filter,
        recordAccessFilter(context.user, 'write'),
        { _id: state.record.id },
      ],
    }));
  }
  const draft = state.record
    ? publicDataRecord(definition.entity, state.record.draft)
    : undefined;
  if (
    state.record?.draft._id !== undefined &&
    state.record.draft._id !== state.record.id
  )
    throw new AppError('invalid_input', 400);
  if (
    state.record &&
    Object.keys(state.record.draft).some(
      (field) =>
        field !== '_id' && !Object.hasOwn(definition.entity.attributes, field)
    )
  )
    throw new AppError('forbidden', 403);
  const scope = {
    actor: context.user.id,
    app: manifest.applicationId,
    page: id,
    relation: state.scope,
    record: state.record?.id ?? (state.record ? 'new' : undefined),
  };
  const dataContext: DataChatContext = {
    key: chatScopeKey(scope),
    applicationId: manifest.applicationId,
    pageId: id,
    entityName: context.entity,
    locale: state.locale,
    metadata: definition.entity,
    selectedIds: [],
    query: state.query,
    lockedScope: state.scope,
    record: state.record
      ? {
          id: state.record.id,
          draft: draft!,
          editableFields:
            state.record.editable && recordWritable ? editableFields : [],
        }
      : undefined,
    capabilities: {
      read: true,
      write: can(context.user, 'write', context.entity),
      create:
        definition.operations?.create !== false &&
        (!context.relation || context.relation.canRelate) &&
        can(context.user, 'write', context.entity),
      update:
        definition.operations?.update !== false &&
        can(context.user, 'write', context.entity),
      delete:
        definition.operations?.delete !== false &&
        can(context.user, 'write', context.entity),
      editDraft:
        !!state.record?.editable && recordWritable && editableFields.length > 0,
    },
  };
  // Browser selections never become records without the same guarded lookup used by clicks.
  for (const selected of state.selectedIds) {
    await getDataRecord(id, selected, state.scope);
    dataContext.selectedIds.push(selected);
  }
  return {
    context,
    definition,
    dataContext,
    policy: policy(context.user),
    public: publicProfile(context.user),
    relationKey: chatScopeKey(context.filter),
  };
}
export async function dataChatStatus(id: string) {
  const state = stateSchema.parse({});
  const current = await contextFor(id, state),
    config = dataChatConfig();
  return {
    available: !!config && (!current.public || config.publicAllowed),
    anonymous: current.public,
    applicationId: manifest.applicationId,
    actorKey: current.policy,
    remedy: localized('en', 'data_chat_configuration'),
  };
}
export async function dataChatRequest(
  id: string,
  raw: unknown,
  request: Request
): Promise<unknown> {
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success || jsonBytes(raw) > 128 * 1024)
    throw new AppError('invalid_input', 400);
  const body = parsed.data,
    state = body.state,
    start = await contextFor(id, state),
    config = dataChatConfig();
  if (!config || (start.public && !config.publicAllowed))
    throw new AppError('data_chat_configuration', 503);
  if (body.conversationId && body.conversationId !== start.dataContext.key)
    throw new AppError('forbidden', 403);
  const storage = start.public
    ? undefined
    : storedChatHistory(start.context.user.id, start.dataContext, start.policy);
  const controller = new AbortController(),
    signal = AbortSignal.any([
      request.signal,
      controller.signal,
      AbortSignal.timeout(90000),
    ]);
  let emit: (event: DataChatEvent) => void = () => {};
  async function current() {
    const value = await contextFor(id, state);
    if (
      value.policy !== start.policy ||
      value.dataContext.key !== start.dataContext.key ||
      value.relationKey !== start.relationKey
    )
      throw new AppError('forbidden', 403);
    return value;
  }
  if (body.operation === 'history')
    return {
      conversationId: start.dataContext.key,
      messages: storage
        ? await storage.adapter.load(start.dataContext, request.signal)
        : [],
    };
  if (body.operation === 'clear') {
    await storage?.adapter.clear(start.dataContext, request.signal);
    anonymousPending.delete(start.dataContext.key);
    return { ok: true };
  }
  if (body.operation === 'confirm' || body.operation === 'cancelConfirmation') {
    await current();
    if (!body.token) throw new AppError('invalid_input', 400);
    let pending: { token: string; call: DataChatToolCall; expires: number };
    if (storage) pending = await storage.takePending(body.token);
    else {
      pending = anonymousPending.get(start.dataContext.key)!;
      anonymousPending.delete(start.dataContext.key);
    }
    if (
      !pending ||
      pending.token !== body.token ||
      pending.expires < Date.now()
    )
      throw new AppError('data_chat_confirmation', 409);
    if (body.operation === 'cancelConfirmation')
      return { ok: true, processed: 0, cancelled: true };
    return mutate(pending.call, true);
  }
  if (
    !body.message ||
    !body.turnId ||
    Buffer.byteLength(body.message) > 16 * 1024
  )
    throw new AppError('invalid_input', 400);
  await storage?.claim(body.turnId);
  async function mutate(
    call: DataChatToolCall,
    confirmed = false
  ): Promise<DataChatToolOutcome> {
    const active = await current(),
      args = call.arguments as Record<string, any>;
    if (
      args.fullEntityName !== active.context.entity ||
      !['insert', 'update', 'delete'].includes(args.operation) ||
      !['current-record', 'current-grid', 'entity'].includes(args.targetScope)
    )
      throw new AppError('invalid_input', 400);
    if (
      !active.dataContext.capabilities[
        args.operation === 'insert' ? 'create' : args.operation
      ]
    )
      throw new AppError('forbidden', 403);
    if (args.operation === 'delete' && !confirmed) {
      const pending = {
        token: randomUUID(),
        call,
        expires: Date.now() + 5 * 60 * 1000,
      };
      if (storage) await storage.pending(pending);
      else {
        for (const [key, value] of anonymousPending)
          if (value.expires < Date.now()) anonymousPending.delete(key);
        if (anonymousPending.size >= 100)
          throw new AppError('data_chat_limit', 429);
        anonymousPending.set(start.dataContext.key, pending);
      }
      emit({
        type: 'action',
        call: {
          id: call.id,
          name: 'confirm_operation',
          arguments: { token: pending.token },
        },
      });
      return { ok: true, value: { confirmationRequired: true } };
    }
    let processed = 0,
      failed = 0;
    if (args.operation === 'insert') {
      if (
        !Array.isArray(args.data) ||
        args.data.length < 1 ||
        args.data.length > 10
      )
        throw new AppError('invalid_input', 400);
      for (const values of args.data) {
        if (
          values &&
          typeof values === 'object' &&
          Object.hasOwn(values, '_id')
        )
          throw new AppError('invalid_input', 400);
        signal.throwIfAborted();
        await current();
        try {
          await saveDataRecord(id, values, state.scope);
          processed++;
        } catch {
          failed++;
        }
      }
    } else {
      const rows = await queryDataPage(
        id,
        DataPageReadQuerySchema.parse({
          filter: args.filter ?? {},
          projection: { _id: 1 },
          limit: 25,
        }),
        state.scope
      );
      const ids =
        args.targetScope === 'current-record'
          ? [state.record?.id ?? state.selectedIds[0]].filter(Boolean)
          : args.targetScope === 'current-grid'
            ? state.selectedIds
            : rows.rows.map((row) => String(row._id));
      if (
        !ids.length ||
        ids.length > 25 ||
        ids.some((value) => !rows.rows.some((row) => String(row._id) === value))
      )
        throw new AppError('invalid_input', 400);
      if (
        args.operation === 'update' &&
        (!Array.isArray(args.data) || args.data.length !== 1)
      )
        throw new AppError('invalid_input', 400);
      if (args.operation === 'update' && Object.hasOwn(args.data[0], '_id'))
        throw new AppError('forbidden', 403);
      for (const recordId of ids) {
        signal.throwIfAborted();
        await current();
        try {
          if (args.operation === 'delete')
            await removeDataRecord(id, recordId, state.scope);
          else {
            const before = await getDataRecord(id, recordId, state.scope);
            await saveDataRecord(
              id,
              { ...before, ...args.data[0], _id: recordId },
              state.scope
            );
          }
          processed++;
        } catch {
          failed++;
        }
      }
    }
    emit({
      type: 'action',
      call: { id: call.id, name: 'refresh_data_page', arguments: {} },
    });
    return { ok: failed === 0, processed, failed };
  }
  async function execute(call: DataChatToolCall): Promise<DataChatToolOutcome> {
    const active = await current();
    if (!DATA_PAGE_TOOL_NAMES.includes(call.name as any))
      throw new AppError('invalid_input', 400);
    const args =
      typeof call.arguments === 'string'
        ? JSON.parse(call.arguments)
        : (call.arguments as Record<string, any>);
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      jsonBytes(args) > 16 * 1024 ||
      (args.fullEntityName && args.fullEntityName !== active.context.entity) ||
      (args.entityName && args.entityName !== active.context.entity)
    )
      throw new AppError('invalid_input', 400);
    const action = (name = call.name, argumentsValue: unknown = args) =>
      emit({
        type: 'action',
        call: { ...call, name, arguments: argumentsValue },
      });
    const outcome = await applyDataPageTool(call.name, args, {
      entityName: active.context.entity,
      filter: async (value) => {
        const filters = filterFromControls(value);
        await listDataRecords(
          id,
          ListQuerySchema.parse({ filters, page: 0, pageSize: 10 }),
          state.scope
        );
        action();
      },
      locate: async (value) => {
        const result = await queryDataPage(
          id,
          {
            filter: Object.fromEntries(
              value.keyFields.map((field, i) => [field, value.keyValues[i]])
            ),
            projection: { _id: 1 },
            limit: 1,
          },
          state.scope
        );
        if (!result.rows[0]?._id) throw new AppError('invalid_input', 404);
        action('select_data_record', { id: String(result.rows[0]._id) });
      },
      navigate: async (value) => {
        const query = ListQuerySchema.parse(state.query ?? {});
        query.page = value.pageNumber
          ? value.pageNumber - 1
          : Math.max(0, query.page + (value.pageDifference ?? 0));
        if (value.pageSize)
          query.pageSize = value.pageSize as typeof query.pageSize;
        const result = await listDataRecords(id, query, state.scope);
        if (value.recordOffset !== undefined) {
          const row = result.rows[value.recordOffset];
          if (!row?._id) throw new AppError('invalid_input', 404);
          action('select_data_record', { id: row._id });
        } else action();
      },
      columns: async (value) => {
        if (
          Object.keys(value).some(
            (field) =>
              !active.definition.columns.some(
                (column) => column.field === field
              )
          )
        )
          throw new AppError('forbidden', 403);
        GridPreferencesSchema.parse({
          ...mergePreferences(active.definition),
          columnSettings: value,
        });
        action();
      },
      sort: async (value) => {
        await listDataRecords(
          id,
          ListQuerySchema.parse({
            ...state.query,
            sortTerms: Object.entries(value ?? {}).map(
              ([field, direction]) => ({
                field,
                direction: direction === 1 ? 'asc' : 'desc',
              })
            ),
          }),
          state.scope
        );
        action();
      },
      openEntity: async () => {
        throw new AppError('forbidden', 403);
      },
      report: async (values) => {
        const pipeline =
          typeof values.pipeline === 'string'
            ? JSON.parse(values.pipeline)
            : values.pipeline;
        return {
          ok: true,
          value: boundedChatValue(
            await queryDataPage(
              id,
              DataPageReadQuerySchema.parse({ pipeline }),
              state.scope
            )
          ),
        };
      },
      operation: async () => mutate({ ...call, arguments: args }),
      draft:
        active.dataContext.record && active.dataContext.capabilities.editDraft
          ? {
              editableFields: active.dataContext.record.editableFields,
              apply: async (patch) => {
                for (const [field, value] of Object.entries(patch)) {
                  const attr = active.definition.entity.attributes[field];
                  if (!isAttrTypeDef(attr) || !validDataValue(attr, value))
                    throw new AppError('invalid_input', 400);
                  await checkReferenceValue(
                    active.context,
                    field,
                    value,
                    active.dataContext.record?.draft[field]
                  );
                }
                action();
              },
            }
          : undefined,
    });
    return outcome ?? { ok: false };
  }
  const admitted = DATA_CHAT_TOOLS.filter(
    (tool) =>
      DATA_PAGE_TOOL_NAMES.includes(tool.function.name as any) &&
      (tool.function.name !== 'edit_record' ||
        start.dataContext.capabilities.editDraft) &&
      (tool.function.name !== 'entity_operations' ||
        start.dataContext.capabilities.write)
  ).map((tool) => ({ ...tool, function: { ...tool.function, strict: false } }));
  const provider = dataChatProvider(config, admitted);
  const history = storage
    ? {
        ...storage.adapter,
        append: async (
          context: DataChatContext,
          messages: ChatMessage[],
          signal: AbortSignal
        ) =>
          storage.adapter.append(
            context,
            messages.map((message) =>
              message.role !== 'user' &&
              /^[a-z][a-z0-9_]+$/.test(message.content)
                ? {
                    ...message,
                    content: localized(state.locale, message.content),
                  }
                : message
            ),
            signal
          ),
      }
    : undefined;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(stream) {
        const encoder = new TextEncoder();
        emit = (event) => {
          if (!controller.signal.aborted)
            stream.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        };
        void (async () => {
          try {
            const result = await runDataChatTurn({
              context: start.dataContext,
              text: body.message!,
              transport: {
                async *stream(input, signal) {
                  await current();
                  yield* provider.stream(input, signal);
                },
              },
              tools: { isCurrent: () => !signal.aborted, execute },
              history,
              initialMessages: start.public
                ? body.history?.map((message) => ({ ...message }))
                : undefined,
              maxRounds: 4,
              signal,
              onMessages: (messages) => {
                for (const message of messages)
                  if (message.role !== 'user')
                    emit({
                      type: 'message',
                      message: /^[a-z][a-z0-9_]+$/.test(message.content)
                        ? {
                            ...message,
                            content: localized(state.locale, message.content),
                          }
                        : message,
                    });
              },
            });
            // A disconnected or incomplete turn still retains its final observed transcript.
            await history?.append(
              start.dataContext,
              result.messages,
              new AbortController().signal
            );
            emit({
              type: 'usage',
              usage: {
                ...result.usage,
                cost: result.costKnown ? result.usage.cost : undefined,
              },
            });
            emit({ type: 'status', status: result.status });
            emit({ type: 'completed' });
          } catch {
            emit({
              type: 'error',
              message: localized(state.locale, 'data_chat_provider'),
            });
          } finally {
            if (!controller.signal.aborted) stream.close();
          }
        })();
      },
      cancel() {
        controller.abort();
      },
    }),
    {
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-store',
      },
    }
  );
}
