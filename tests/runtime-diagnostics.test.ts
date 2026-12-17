import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError, DataWriteRefusal, publicError } from '../src/server/errors';

test('typed public errors survive a method wrapper while unknown causes stay private', () => {
  const deliberate = new Error('method failed', { cause: new AppError('invalid_code', 400) });
  assert.deepEqual({ code: publicError(deliberate).code, status: publicError(deliberate).status },
    { code: 'invalid_code', status: 400 });
  const unknown = new Error('method failed', { cause: new Error('private detail') });
  assert.deepEqual({ code: publicError(unknown).code, status: publicError(unknown).status },
    { code: 'internal_error', status: 500 });
});

test('verification diagnostics carry only a valid request identity and route', () => {
  const previous = process.env.NAYTRON_VERIFICATION;
  const original = console.error;
  const lines: string[] = [];
  process.env.NAYTRON_VERIFICATION = '1';
  console.error = (...parts: unknown[]) => lines.push(parts.join(' '));
  try {
    const request = new Request('http://localhost/api/data/example?private=1', {
      headers: { 'x-naytron-verification-request': 'flow/step-1' },
    });
    publicError(new Error('private value'), request);
    publicError(new Error('private value'));
    assert.equal(lines.length, 2);
    const correlated = JSON.parse(lines[0].slice('NAYTRON_RUNTIME_DIAGNOSTIC '.length));
    assert.equal(correlated.request, 'flow/step-1');
    assert.equal(correlated.route, '/api/data/example');
    assert.equal(correlated.message, undefined);
    assert.equal(lines[0].includes('private=1'), false);
    const uncorrelated = JSON.parse(lines[1].slice('NAYTRON_RUNTIME_DIAGNOSTIC '.length));
    assert.equal(uncorrelated.request, undefined);
    assert.equal(uncorrelated.route, undefined);
  } finally {
    console.error = original;
    if (previous === undefined) delete process.env.NAYTRON_VERIFICATION;
    else process.env.NAYTRON_VERIFICATION = previous;
  }
});

test('verification diagnostics retain only bounded Mongo validator field types', () => {
  const previous = process.env.NAYTRON_VERIFICATION;
  const original = console.error;
  const lines: string[] = [];
  console.error = (...parts: unknown[]) => lines.push(parts.join(' '));
  try {
    process.env.NAYTRON_VERIFICATION = '1';
    const error = Object.assign(new Error('private document value'), {
      name: 'MongoServerError', code: 121,
      errInfo: { details: { schemaRulesNotSatisfied: [{
        operatorName: 'properties', propertiesNotSatisfied: [{
          propertyName: 'optionalLink', details: [{ operatorName: 'bsonType',
            specifiedAs: { bsonType: 'objectId' }, consideredValue: 'private document value' }],
        }],
      }] } },
    });
    const wrapped = new Error('method wrapper', {cause: error});
    const mapped = publicError(wrapped, new Request('http://localhost/api/action'));
    assert.equal(mapped.code, 'database_conflict');
    assert.equal(mapped.status, 409);
    assert.equal(lines.length, 1);
    const diagnostic = JSON.parse(lines[0].slice('NAYTRON_RUNTIME_DIAGNOSTIC '.length));
    assert.deepEqual(diagnostic.validation,
      [{ field: 'optionalLink', expectedTypes: ['objectId'] }]);
    assert.equal(diagnostic.code, 121);
    assert.equal(diagnostic.name, 'MongoServerError');
    assert.equal(lines[0].includes('private document value'), false);
    assert.equal(lines[0].includes('consideredValue'), false);
    publicError(Object.assign(new Error('private'), { code: 121,
      errInfo: { details: { propertyName: 'invalid\nfield', operatorName: 'bsonType',
        specifiedAs: { bsonType: 'objectId' } } } }));
    assert.equal(JSON.parse(lines[1].slice('NAYTRON_RUNTIME_DIAGNOSTIC '.length)).validation,
      undefined);
    delete process.env.NAYTRON_VERIFICATION;
    publicError(error);
    assert.equal(lines.length, 2);
  } finally {
    console.error = original;
    if (previous === undefined) delete process.env.NAYTRON_VERIFICATION;
    else process.env.NAYTRON_VERIFICATION = previous;
  }
});

test('Mongoose validation diagnostics keep bounded fields and kinds without values or messages', () => {
  const previous = process.env.NAYTRON_VERIFICATION;
  const original = console.error;
  const lines: string[] = [];
  process.env.NAYTRON_VERIFICATION = '1';
  console.error = (...parts: unknown[]) => lines.push(parts.join(' '));
  try {
    const error = Object.assign(new Error('private validation message'), { name: 'ValidationError',
      errors: { createdAt: { path: 'createdAt', kind: 'required', value: 'secret', message: 'private' },
        unsafe: { path: 'bad\nfield', kind: 'required' } } });
    assert.equal(publicError(new Error('wrapper', { cause: error }), new Request('http://localhost/api/create', {
      headers: { 'x-naytron-verification-request': 'flow/api-1' } })).status, 409);
    const result = JSON.parse(lines[0].slice('NAYTRON_RUNTIME_DIAGNOSTIC '.length));
    assert.equal(result.name, 'ValidationError');
    assert.deepEqual(result.validation, [{ field: 'createdAt', expectedTypes: [], kind: 'required' }]);
    assert.equal(result.request, 'flow/api-1');
    assert.ok(!lines[0].includes('secret') && !lines[0].includes('private'));
  } finally { console.error = original;
    if (previous === undefined) delete process.env.NAYTRON_VERIFICATION;
    else process.env.NAYTRON_VERIFICATION = previous;
  }
});

test('cyclic causes are bounded and deliberate public errors keep precedence',()=>{
  const loop = new Error('private'); Object.assign(loop,{cause:loop});
  assert.equal(publicError(loop).code,'internal_error');
  const failure=Object.assign(new Error('database'),{code:121,cause:new AppError('declared_error',422)});
  assert.equal(publicError(failure).code,'declared_error');
  assert.equal(publicError(new Error('method',{cause:Object.assign(new Error('network'),{name:'MongoNetworkError'})})).status,503);
});

test('write refusal remains public forbidden while verification receives only its field and operation', () => {
  const previous = process.env.NAYTRON_VERIFICATION;
  const original = console.error;
  const lines: string[] = [];
  console.error = (...parts: unknown[]) => lines.push(parts.join(' '));
  try {
    const error = new Error('private payload', { cause: new DataWriteRefusal('identity', 'create', 'public_value') });
    delete process.env.NAYTRON_VERIFICATION;
    assert.equal(publicError(error).code, 'forbidden');
    assert.equal(lines.length, 0);
    process.env.NAYTRON_VERIFICATION = '1';
    const mapped = publicError(error, new Request('http://localhost/api/data/entries?private=1', {
      headers: { 'x-naytron-verification-request': 'create/api-0' },
    }));
    assert.equal(mapped.status, 403);
    const diagnostic = JSON.parse(lines[0].slice('NAYTRON_RUNTIME_DIAGNOSTIC '.length));
    assert.deepEqual(diagnostic.writeRefusal, { field: 'identity', operation: 'create', kind: 'public_value' });
    assert.equal(diagnostic.request, 'create/api-0');
    assert.ok(!lines[0].includes('private'));
  } finally { console.error = original;
    if (previous === undefined) delete process.env.NAYTRON_VERIFICATION;
    else process.env.NAYTRON_VERIFICATION = previous;
  }
});
