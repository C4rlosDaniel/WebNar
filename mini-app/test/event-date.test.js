'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const AGREvento = require('../../event-date.js');
const ROOT = path.resolve(__dirname, '..', '..');

function fakeNode(attrs) {
  return {
    attrs: Object.assign({}, attrs),
    textContent: '',
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
  };
}

test('mantém a cópia do painel idêntica ao módulo compartilhado', () => {
  const raiz = fs.readFileSync(path.join(ROOT, 'event-date.js'), 'utf8');
  const painel = fs.readFileSync(path.join(ROOT, 'mini-app', 'public', 'event-date.js'), 'utf8');
  assert.equal(painel, raiz);
});

test('normaliza data e horário e rejeita valores inválidos', () => {
  assert.deepEqual(
    AGREvento.normalizeEvento({ data: ' 2027-01-06 ', hora: '17:00:00' }),
    { data: '2027-01-06', hora: '17:00' },
  );
  assert.deepEqual(
    AGREvento.normalizeEvento({ data: '2027-03-10', hora: '09:05' }),
    { data: '2027-03-10', hora: '09:05' },
  );

  const invalid = [
    { data: '2027-02-30', hora: '17:00' },
    { data: '2027-13-01', hora: '17:00' },
    { data: '1999-12-31', hora: '17:00' },
    { data: '2101-01-01', hora: '17:00' },
    { data: '2027-01-06', hora: '24:00' },
    { data: '2027-01-06', hora: '17:60' },
    { data: '2027-01-06', hora: '17' },
    { data: '06/01/2027', hora: '17:00' },
    { data: '2027-01-06', hora: '' },
    null,
  ];
  for (const entry of invalid) {
    assert.equal(AGREvento.normalizeEvento(entry), null, JSON.stringify(entry));
  }
});

test('formata os textos com data nos formatos usados pela landing e pelo painel', () => {
  const padrao = { data: '2027-01-06', hora: '17:00' };
  assert.equal(AGREvento.formatEvento(padrao, 'data-curta'), '06/01/2027');
  assert.equal(AGREvento.formatEvento(padrao, 'hora'), '17h');
  assert.equal(AGREvento.formatEvento(padrao, 'hora-completa'), '17h (horário de Brasília)');
  assert.equal(AGREvento.formatEvento(padrao, 'curto'), '06/01/2027 às 17h');
  assert.equal(AGREvento.formatEvento(padrao, 'data-hora'), '06/01/2027 às 17h (horário de Brasília)');
  assert.equal(AGREvento.formatEvento(padrao, 'data-hora-virgula'), '06/01/2027, às 17h (horário de Brasília)');
  assert.equal(AGREvento.formatEvento(padrao, 'data-hora-ponto'), '06/01/2027 · 17h (horário de Brasília)');
  assert.equal(AGREvento.formatEvento(padrao, 'data-hora-meio'), '06/01/2027 · 17h (horário de Brasília)');
  assert.equal(AGREvento.formatEvento(padrao, 'data-longa'), 'Quarta-feira, 6 de janeiro de 2027');
  assert.equal(
    AGREvento.formatEvento(padrao, 'data-longa-hora'),
    'Quarta-feira, 6 de janeiro de 2027, às 17h (horário de Brasília)',
  );
  assert.equal(AGREvento.formatEvento(padrao, 'dia'), '06');
  assert.equal(AGREvento.formatEvento(padrao, 'mes-curto'), 'Jan');
  assert.equal(AGREvento.formatEvento(padrao, 'mes-longo'), 'janeiro');
  assert.equal(AGREvento.formatEvento(padrao, 'ano'), '2027');
  assert.equal(AGREvento.formatEvento(padrao, 'formato-inexistente'), null);

  const outraData = { data: '2027-03-10', hora: '09:05' };
  assert.equal(AGREvento.formatEvento(outraData, 'data-longa'), 'Quarta-feira, 10 de março de 2027');
  assert.equal(AGREvento.formatEvento(outraData, 'curto'), '10/03/2027 às 9h05');
  assert.equal(AGREvento.formatEvento(outraData, 'mes-curto'), 'Mar');
  assert.equal(AGREvento.getInicioIso(outraData), '2027-03-10T09:05:00-03:00');
  assert.equal(AGREvento.getInicioIso(padrao), '2027-01-06T17:00:00-03:00');
  assert.equal(AGREvento.getInicioIso({ data: '2027-02-30', hora: '17:00' }), null);
});

test('applyEvento atualiza somente os nós marcados com data e suporta templates/atributos', () => {
  const dataLonga = fakeNode({ 'data-evento': 'data-longa' });
  const dia = fakeNode({ 'data-evento': 'dia' });
  const titulo = fakeNode({ 'data-evento-tpl': 'Webinar AGR | {curto}' });
  const meta = fakeNode({
    content: 'antigo',
    'data-evento-tpl': 'Dia {data-hora-virgula}.',
    'data-evento-attr': 'content',
  });
  const semMarcador = fakeNode({});
  semMarcador.textContent = 'não deve mudar';

  const root = {
    querySelectorAll(selector) {
      if (selector === '[data-evento]') return [dataLonga, dia];
      if (selector === '[data-evento-tpl]') return [titulo, meta];
      return [];
    },
  };

  assert.equal(AGREvento.applyEvento(root, { data: '2027-03-10', hora: '09:05' }), true);
  assert.equal(dataLonga.textContent, 'Quarta-feira, 10 de março de 2027');
  assert.equal(dia.textContent, '10');
  assert.equal(titulo.textContent, 'Webinar AGR | 10/03/2027 às 9h05');
  assert.equal(meta.attrs.content, 'Dia 10/03/2027, às 9h05 (horário de Brasília).');
  assert.equal(meta.attrs['data-evento-tpl'], 'Dia {data-hora-virgula}.');
  assert.equal(semMarcador.textContent, 'não deve mudar');
  assert.equal(AGREvento.applyEvento(root, { data: 'inválida', hora: '09:05' }), false);
});
