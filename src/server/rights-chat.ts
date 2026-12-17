import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  executeRightsAssistantTool,
  rightsAssistantInstructions,
  rightsAssistantOverview,
  rightsProposalText,
  userRightsAssistantTools,
  type RightsMutationProposal,
} from '@gdmn/user-rights';
import {
  runDataChatTurn,
  type DataChatContext,
  type DataChatEvent,
  type ChatMessage,
} from '@gdmn/data-chat/server';
import {
  requireRightsAdministrator,
  loadUserRights,
  saveUserRights,
} from './user-rights';
import { dataChatConfig, dataChatProvider } from './data-chat-provider';
import { storedChatHistory, chatScopeKey } from './data-chat-history';
import { AppError } from './errors';
import manifest from './manifest';
import { errorText, selectLocale } from '../i18n/dictionaries';
const selection = z
  .object({
    visibleRoleScope: z
      .object({
        subjectCount: z.number().int().min(0).max(100000),
        canUseWildcardDescriptor: z.boolean(),
        wildcardDescriptor: z
          .object({
            subjectName: z.string().max(512),
            attributeName: z.string().max(512).optional(),
          })
          .strict()
          .nullable(),
      })
      .strict()
      .optional(),
    mode: z.enum(['role', 'user']),
    subjectType: z.enum(['entity', 'attribute', 'system', 'action']),
    selectedRoleId: z.string().max(80).optional(),
    selectedUserId: z.string().max(80).optional(),
    subjectFilter: z.string().max(512).optional(),
    inspection: z
      .object({
        subject: z
          .object({
            subjectName: z.string().max(512),
            attributeName: z.string().max(512).optional(),
          })
          .strict(),
        accessType: z
          .enum(['read', 'write', 'reference', 'execute'])
          .optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
const schema = z
  .object({
    operation: z.enum([
      'history',
      'clear',
      'turn',
      'confirm',
      'cancelConfirmation',
    ]),
    selection,
    locale: z.string().max(64),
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
  })
  .strict();
export async function rightsChatStatus() {
  const actor = await requireRightsAdministrator();
  return {
    available: !!dataChatConfig(),
    applicationId: manifest.applicationId,
    actorKey: chatScopeKey(actor),
  };
}
export async function rightsChatRequest(raw: unknown, request: Request) {
  const actor = await requireRightsAdministrator(),
    config = dataChatConfig();
  if (!config) throw new AppError('data_chat_configuration', 503);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AppError('invalid_input', 400);
  const body = parsed.data,
    policy = chatScopeKey(actor);
  const context: DataChatContext = {
    key: chatScopeKey({
      actor: actor.id,
      app: manifest.applicationId,
      page: 'user-rights',
      selection: body.selection,
    }),
    applicationId: manifest.applicationId,
    pageId: 'user-rights',
    entityName: 'starter:Role',
    locale: body.locale,
    metadata: {
      instructions: rightsAssistantInstructions,
      overview: rightsAssistantOverview(
        await loadUserRights(body.locale),
        body.selection
      ),
    },
    selectedIds: [],
    capabilities: { read: true, write: true },
  };
  if (body.conversationId && body.conversationId !== context.key)
    throw new AppError('forbidden', 403);
  const storage = storedChatHistory(actor.id, context, policy);
  const visibleMessage = (message: ChatMessage): ChatMessage =>
    message.role !== 'user' && /^[a-z][a-z0-9_]+$/.test(message.content)
      ? {
          ...message,
          content: errorText(
            message.content === 'invalid_input'
              ? 'rights_chat_input'
              : message.content,
            selectLocale(body.locale)
          ),
        }
      : message;
  const history = {
    ...storage.adapter,
    append: async (...args: Parameters<typeof storage.adapter.append>) =>
      storage.adapter.append(args[0], args[1].map(visibleMessage), args[2]),
  };
  const current = async () => {
    const user = await requireRightsAdministrator();
    if (user.id !== actor.id || chatScopeKey(user) !== policy)
      throw new AppError('forbidden', 403);
  };
  if (body.operation === 'history')
    return {
      conversationId: context.key,
      messages: await storage.adapter.load(context, request.signal),
    };
  if (body.operation === 'clear') {
    await storage.adapter.clear(context, request.signal);
    return { ok: true };
  }
  const ru = body.locale.startsWith('ru');
  if (body.operation === 'confirm' || body.operation === 'cancelConfirmation') {
    if (!body.token) throw new AppError('invalid_input', 400);
    const pending = await storage.takePending(body.token);
    await current();
    if (body.operation === 'cancelConfirmation')
      return {
        ok: true,
        message: ru ? 'Изменение отменено.' : 'Change cancelled.',
      };
    if (Date.now() > pending.expires)
      throw new AppError('data_chat_confirmation', 409);
    const proposal = pending.proposal as RightsMutationProposal,
      snapshot = await loadUserRights();
    const before =
      proposal.operation === 'rolePermissions'
        ? snapshot.roles.find((role) => role.id === proposal.id)?.permissions
        : snapshot.users.find((user) => user.assignmentId === proposal.id)
            ?.roleIds;
    if (!before || JSON.stringify(before) !== JSON.stringify(proposal.before))
      throw new AppError('data_chat_confirmation', 409);
    const result = await saveUserRights(
      proposal.operation === 'rolePermissions'
        ? {
            operation: proposal.operation,
            id: proposal.id,
            permissions: proposal.permissions,
          }
        : {
            operation: proposal.operation,
            id: proposal.id,
            roleIds: proposal.roleIds,
          }
    );
    return {
      ok: true,
      value: result,
      message: ru ? 'Изменения сохранены.' : 'Changes saved.',
    };
  }
  if (!body.turnId || !body.message) throw new AppError('invalid_input', 400);
  await storage.claim(body.turnId);
  const controller = new AbortController(),
    signal = AbortSignal.any([
      request.signal,
      controller.signal,
      AbortSignal.timeout(90000),
    ]);
  const provider = dataChatProvider(
    config,
    userRightsAssistantTools,
    rightsAssistantInstructions
  );
  let proposalPrepared = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(stream) {
        let closed = false;
        const emit = (event: DataChatEvent) => {
          if (!closed && !controller.signal.aborted)
            stream.enqueue(
              new TextEncoder().encode(JSON.stringify(event) + '\n')
            );
        };
        void (async () => {
          try {
            const result = await runDataChatTurn({
              context,
              text: body.message!,
              signal,
              maxRounds: 4,
              history,
              transport: {
                async *stream(input, abort) {
                  await current();
                  for await (const event of provider.stream(input, abort)) {
                    await current();
                    yield event;
                  }
                },
              },
              tools: {
                isCurrent: () => !signal.aborted,
                async execute(call) {
                  await current();
                  const snapshot = await loadUserRights(body.locale),
                    outcome = executeRightsAssistantTool(
                      snapshot,
                      body.selection,
                      call.name,
                      call.arguments
                    );
                  if (!outcome.proposal)
                    return { ok: true, value: outcome.value };
                  if (proposalPrepared)
                    throw new AppError('data_chat_confirmation', 409);
                  proposalPrepared = true;
                  const token = randomUUID();
                  await storage.pending({
                    token,
                    proposal: outcome.proposal,
                    expires: Date.now() + 10 * 60 * 1000,
                  });
                  emit({
                    type: 'action',
                    call: {
                      id: call.id + ':confirmation',
                      name: 'confirm_operation',
                      arguments: {
                        token,
                        question: rightsProposalText(
                          outcome.proposal,
                          body.locale
                        ),
                      },
                    },
                  });
                  return {
                    ok: true,
                    value: {
                      status: 'awaiting-confirmation',
                      label: outcome.proposal.label,
                    },
                  };
                },
              },
              onMessages: (messages) => {
                for (const message of messages)
                  if (message.role !== 'user')
                    emit({ type: 'message', message: visibleMessage(message) });
              },
            });
            await history.append(
              context,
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
              message: ru
                ? 'Не удалось выполнить запрос. Проверьте права и настройки чата.'
                : 'Could not complete the request. Check current rights and chat configuration.',
            });
          } finally {
            if (!controller.signal.aborted) {
              closed = true;
              stream.close();
            }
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
