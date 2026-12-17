import 'server-only';
import { createHash } from 'node:crypto';
import { Schema, type Model } from 'mongoose';
import {
  normalizeChatMessages,
  jsonBytes,
  type ChatMessage,
  type DataChatHistoryAdapter,
  type DataChatContext,
} from '@gdmn/data-chat/server';
import { requireReadyDatabase } from './database';
import { AppError } from './errors';

type StoredHistory = {
  key: string;
  actor: string;
  application: string;
  policy: string;
  messages: string;
  turns: string[];
  pending?: string;
};
const name = 'starter:DataChatHistory';
const schema = new Schema<StoredHistory>(
  {
    key: { type: String, required: true, unique: true },
    actor: { type: String, required: true },
    application: { type: String, required: true },
    policy: { type: String, required: true },
    messages: { type: String, required: true },
    turns: { type: [String], required: true },
    pending: String,
  },
  {
    collection: 'starter-DataChatHistory',
    autoCreate: false,
    autoIndex: false,
    bufferCommands: false,
  }
);
export const chatScopeKey = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function model() {
  const { connection } = await requireReadyDatabase();
  const history = (connection.models[name] ??
    connection.model(name, schema)) as Model<StoredHistory>;
  await history.collection.createIndex({ key: 1 }, { unique: true });
  return history;
}
export function storedChatHistory(
  actor: string,
  context: DataChatContext,
  policy: string
) {
  const filter = {
    key: context.key,
    actor,
    application: context.applicationId,
  };
  const adapter: DataChatHistoryAdapter = {
    async load() {
      const item = await (await model()).findOne({ ...filter, policy }).lean();
      return item ? normalizeChatMessages(JSON.parse(item.messages)) : [];
    },
    async append(_, messages) {
      const current = await adapter.load(context, new AbortController().signal);
      const next = [
        ...new Map(
          normalizeChatMessages([...current, ...messages]).map((message) => [
            message.id ?? JSON.stringify(message),
            message,
          ])
        ).values(),
      ].slice(-60);
      while (jsonBytes(next) > 192 * 1024) next.shift();
      await (
        await model()
      ).updateOne(
        filter,
        {
          $set: { messages: JSON.stringify(next), policy },
          $setOnInsert: { turns: [] },
        },
        { upsert: true }
      );
    },
    async clear() {
      await (
        await model()
      ).updateOne(filter, {
        $set: { messages: '[]', policy },
        $unset: { pending: 1 },
      });
    },
  };
  return {
    adapter,
    async claim(turnId: string) {
      const history = await model();
      await history.updateOne(
        filter,
        { $setOnInsert: { ...filter, policy, messages: '[]', turns: [] } },
        { upsert: true }
      );
      const result = await history.updateOne(
        { ...filter, turns: { $ne: turnId } },
        { $push: { turns: { $each: [turnId], $slice: -60 } } }
      );
      if (!result.modifiedCount)
        throw new AppError('data_chat_duplicate_turn', 409);
    },
    async pending(value: unknown) {
      await (
        await model()
      ).updateOne(filter, { $set: { pending: JSON.stringify(value), policy } });
    },
    async takePending(token: string) {
      const item = await (
        await model()
      )
        .findOneAndUpdate(
          { ...filter, policy, pending: { $exists: true } },
          { $unset: { pending: 1 } },
          { returnDocument: 'before' }
        )
        .lean();
      const value = item?.pending ? JSON.parse(item.pending) : null;
      if (!value || value.token !== token)
        throw new AppError('data_chat_confirmation', 409);
      return value;
    },
  };
}
