import test from 'node:test';
import assert from 'node:assert/strict';
import { stampDataPageAudit, stampSystemAudit } from '../src/server/data-page-audit';

const attributes = {
  createdBy: { type: 'objectid', system: true },
  createdAt: { type: 'timestamp', system: true },
  updatedBy: { type: 'objectid', system: true },
  updatedAt: { type: 'timestamp', system: true },
  businessTime: { type: 'timestamp', system: false },
} as const;

test('standard creation stamps only declared system audit fields with server actor', () => {
  const record: Record<string, unknown> = { businessTime: 'retained' };
  const at = new Date('2026-01-02T03:04:05Z');
  stampDataPageAudit({ set: (name, value) => { record[name] = value; } },
    { attributes } as never, 'actor-id', true, at);
  assert.deepEqual(record, { businessTime: 'retained',
    createdBy: 'actor-id', createdAt: at, updatedBy: 'actor-id', updatedAt: at });
});

test('standard update preserves creation fields and ignores non-system lookalikes', () => {
  const record: Record<string, unknown> = { createdBy: 'original', createdAt: 'original-date' };
  stampDataPageAudit({ set: (name, value) => { record[name] = value; } },
    { attributes: { ...attributes, updatedBy: { type: 'objectid', system: false } } } as never,
    'new-actor', false, new Date('2026-01-02T03:04:05Z'));
  assert.equal(record.createdBy, 'original');
  assert.equal(record.createdAt, 'original-date');
  assert.equal(record.updatedBy, undefined);
  assert.ok(record.updatedAt instanceof Date);
});

test('custom authenticated creation uses the same schema-aware audit stamp', () => {
  const record: Record<string, unknown> = { title: 'example' };
  const at = new Date('2026-01-02T03:04:05Z');
  stampSystemAudit({ set: (name, value) => { record[name] = value; } },
    { attributes: { ...attributes, createdAt: { type: 'string', system: true } } } as never,
    'actor-id', true, at);
  assert.deepEqual(record, { title: 'example', createdBy: 'actor-id',
    updatedBy: 'actor-id', updatedAt: at });
});
