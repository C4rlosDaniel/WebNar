'use strict';

process.env.HOST = '127.0.0.1';
process.env.PORT = '5600';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'chave-de-teste-sem-valor-real';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isTrustedLocalRequest, normalizeInscricaoId, normalizeEventoConfig } = require('../server');

function fakeReq(headers) {
  return { headers };
}

test('normaliza UUID de inscrição e rejeita identificadores inválidos', () => {
  assert.equal(
    normalizeInscricaoId(' 550E8400-E29B-41D4-A716-446655440000 '),
    '550e8400-e29b-41d4-a716-446655440000',
  );
  assert.equal(normalizeInscricaoId('550e8400-e29b-41d4-a716-44665544000'), null);
  assert.equal(normalizeInscricaoId('1; drop table inscricoes'), null);
  assert.equal(normalizeInscricaoId(''), null);
  assert.equal(normalizeInscricaoId(null), null);
});

test('normaliza a data do evento e rejeita valores inválidos', () => {
  assert.deepEqual(normalizeEventoConfig({ data: '2027-03-10', hora: '09:05:00' }), {
    data: '2027-03-10',
    hora: '09:05',
  });
  assert.equal(normalizeEventoConfig({ data: '2027-02-30', hora: '09:05' }), null);
  assert.equal(normalizeEventoConfig({ data: '2027-03-10', hora: '25:00' }), null);
  assert.equal(normalizeEventoConfig(null), null);
});

test('aceita Host de loopback na porta do painel', () => {
  assert.equal(isTrustedLocalRequest(fakeReq({ host: '127.0.0.1:5600' })), true);
  assert.equal(isTrustedLocalRequest(fakeReq({ host: 'localhost:5600' })), true);
  assert.equal(isTrustedLocalRequest(fakeReq({ host: '[::1]:5600' })), true);
});

test('bloqueia Host externo, porta diferente e Host ausente', () => {
  assert.equal(isTrustedLocalRequest(fakeReq({ host: 'evil.example:5600' })), false);
  assert.equal(isTrustedLocalRequest(fakeReq({ host: '127.0.0.1:5601' })), false);
  assert.equal(isTrustedLocalRequest(fakeReq({ host: '127.0.0.1' })), false);
  assert.equal(isTrustedLocalRequest(fakeReq({ host: '[::1' })), false);
  assert.equal(isTrustedLocalRequest(fakeReq({})), false);
});

test('aceita Origin do próprio painel e bloqueia Origin de outro site', () => {
  const host = '127.0.0.1:5600';
  assert.equal(
    isTrustedLocalRequest(fakeReq({ host, origin: 'http://127.0.0.1:5600' })),
    true,
  );
  assert.equal(
    isTrustedLocalRequest(fakeReq({ host: 'localhost:5600', origin: 'http://localhost:5600' })),
    true,
  );
  assert.equal(
    isTrustedLocalRequest(fakeReq({ host, origin: 'https://evil.example' })),
    false,
  );
  assert.equal(
    isTrustedLocalRequest(fakeReq({ host, origin: 'http://127.0.0.1:5500' })),
    false,
  );
  assert.equal(
    isTrustedLocalRequest(fakeReq({ host, origin: 'http://localhost:5600' })),
    false,
  );
  assert.equal(
    isTrustedLocalRequest(fakeReq({ host, origin: 'null' })),
    false,
  );
});
