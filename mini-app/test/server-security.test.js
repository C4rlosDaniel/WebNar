'use strict';

process.env.HOST = '127.0.0.1';
process.env.PORT = '5600';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'chave-de-teste-sem-valor-real';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isTrustedLocalRequest } = require('../server');

function fakeReq(headers) {
  return { headers };
}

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
