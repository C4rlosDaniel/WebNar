'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  validateRegistration,
  validateFields,
  normalizeUuid,
  normalizeWhatsapp,
  mapRpcResult,
} = require('../lib/validation');

function makeBody(overrides = {}) {
  return {
    nome: '  Ana   Souza ',
    email: ' Ana.Souza@Empresa.com.br ',
    empresa: ' Loja Exemplo ',
    segmento: 'Comércio',
    cargo: ' Proprietária ',
    whatsapp: '+55 (11) 91234-5678',
    consentimento: true,
    website: '',
    elapsedMs: 3000,
    submissionId: crypto.randomUUID(),
    ...overrides,
  };
}

test('aceita inscrição válida e normaliza os campos', () => {
  const submissionId = crypto.randomUUID();
  const result = validateRegistration(makeBody({ submissionId }));

  assert.equal(result.ok, true);
  assert.equal(result.data.submissionId, submissionId);
  assert.equal(result.data.nome, 'Ana Souza');
  assert.equal(result.data.email, 'ana.souza@empresa.com.br');
  assert.equal(result.data.empresa, 'Loja Exemplo');
  assert.equal(result.data.segmento, 'Comércio');
  assert.equal(result.data.cargo, 'Proprietária');
  assert.equal(result.data.whatsapp, '11912345678');
  assert.equal(result.data.consentimento, true);
  assert.equal('website' in result.data, false);
});

test('WhatsApp é opcional e aceita DDD com 10 ou 11 dígitos', () => {
  assert.equal(validateFields({ ...makeBody(), whatsapp: '' }).errors.whatsapp, undefined);
  assert.equal(normalizeWhatsapp(''), '');
  assert.equal(normalizeWhatsapp('(11) 3456-7890'), '1134567890');
  assert.equal(normalizeWhatsapp('+55 11 91234-5678'), '11912345678');
  assert.equal(normalizeWhatsapp('123'), null);
  assert.equal(normalizeWhatsapp('(00) 91234-5678'), null);
});

test('rejeita campos inválidos com mensagens por campo', () => {
  const { errors } = validateFields({
    nome: 'A',
    email: 'invalido',
    empresa: '',
    segmento: 'Saúde',
    cargo: '',
    whatsapp: '999',
    consentimento: false,
  });

  assert.deepEqual(Object.keys(errors).sort(), [
    'cargo',
    'consentimento',
    'email',
    'empresa',
    'nome',
    'segmento',
    'whatsapp',
  ]);
  assert.equal(errors.consentimento, 'É necessário aceitar a Política de Privacidade para continuar.');
});

test('bloqueia honeypot, tempo mínimo e envio sem UUID', () => {
  const spam = validateRegistration(makeBody({ website: 'http://spam.example' }));
  assert.equal(spam.ok, false);
  assert.equal(spam.status, 400);
  assert.equal(spam.body.code, 'SPAM');

  const fast = validateRegistration(makeBody({ elapsedMs: 2499 }));
  assert.equal(fast.ok, false);
  assert.equal(fast.status, 400);
  assert.equal(fast.body.code, 'SPAM');

  const noId = validateRegistration(makeBody({ submissionId: 'abc' }));
  assert.equal(noId.ok, false);
  assert.equal(noId.status, 400);
  assert.equal(noId.body.code, 'BAD_REQUEST');

  const invalidBody = validateRegistration(null);
  assert.equal(invalidBody.ok, false);
  assert.equal(invalidBody.status, 400);
});

test('UUID em formato hexadecimal de 32 caracteres é normalizado', () => {
  const hex = 'abcdef0123456789abcdef0123456789';
  assert.equal(normalizeUuid(hex), 'abcdef01-2345-6789-abcd-ef0123456789');
  assert.equal(normalizeUuid('nao-e-uuid'), null);

  const result = validateRegistration(makeBody({ submissionId: hex }));
  assert.equal(result.ok, true);
  assert.equal(result.data.submissionId, 'abcdef01-2345-6789-abcd-ef0123456789');
});

test('mapeia respostas do RPC para os status HTTP corretos', () => {
  assert.deepEqual(mapRpcResult({ ok: true, id: 'abc', code: 'CREATED' }), {
    status: 200,
    body: { ok: true, id: 'abc', code: 'CREATED' },
  });
  assert.equal(mapRpcResult({ ok: false, code: 'VALIDATION' }).status, 422);
  assert.equal(mapRpcResult({ ok: false, code: 'DUPLICATE' }).status, 409);
  assert.equal(mapRpcResult({ ok: false, code: 'BAD_REQUEST' }).status, 400);
  assert.equal(mapRpcResult({ ok: true, id: '' }).status, 502);
  assert.equal(mapRpcResult({ ok: true }).status, 502);
  assert.equal(mapRpcResult(null).status, 502);
});

test('origemLead é opcional, saneada e limitada a 80 caracteres', () => {
  const comOrigem = validateRegistration(makeBody({ origemLead: '  Instagram \n Stories  ' }));
  assert.equal(comOrigem.ok, true);
  assert.equal(comOrigem.data.origemLead, 'Instagram Stories');

  const longa = validateRegistration(makeBody({ origemLead: 'x'.repeat(120) }));
  assert.equal(longa.ok, true);
  assert.equal(longa.data.origemLead.length, 80);

  const vazia = validateRegistration(makeBody({ origemLead: '   ' }));
  assert.equal(vazia.ok, true);
  assert.equal(vazia.data.origemLead, '');
});

test('origemInformada aceita opções e "Outro: detalhe" e rejeita valor desconhecido', () => {
  const instagram = validateRegistration(makeBody({ origemInformada: 'Instagram' }));
  assert.equal(instagram.ok, true);
  assert.equal(instagram.data.origemInformada, 'Instagram');

  const outro = validateRegistration(makeBody({ origemInformada: '  Outro:  grupo de WhatsApp  ' }));
  assert.equal(outro.ok, true);
  assert.equal(outro.data.origemInformada, 'Outro: grupo de WhatsApp');

  const vazia = validateRegistration(makeBody({ origemInformada: '' }));
  assert.equal(vazia.ok, true);
  assert.equal(vazia.data.origemInformada, '');

  const invalida = validateRegistration(makeBody({ origemInformada: 'TikTok' }));
  assert.equal(invalida.ok, false);
  assert.equal(invalida.status, 422);
  assert.match(invalida.body.fields.origemInformada, /como você ficou sabendo/);
});

test('rejeita campos acima dos limites', () => {
  const { errors } = validateFields({
    ...makeBody(),
    nome: 'a'.repeat(121),
    email: `${'a'.repeat(250)}@x.com`,
    empresa: 'e'.repeat(121),
    cargo: 'c'.repeat(101),
    whatsapp: '9'.repeat(31),
  });

  assert.match(errors.nome, /no máximo 120/);
  assert.match(errors.email, /e-mail válido/);
  assert.match(errors.empresa, /no máximo 120/);
  assert.match(errors.cargo, /no máximo 100/);
  assert.match(errors.whatsapp, /WhatsApp válido/);
});
