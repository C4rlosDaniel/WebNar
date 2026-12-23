'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeWorkbookBytes, XLSX_MIME } = require('../public/export-xlsx.js');

const decoder = new TextDecoder();

function readStoredZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map();
  let offset = 0;

  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    const data = bytes.subarray(dataStart, dataStart + size);
    assert.equal(method, 0, 'arquivos do .xlsx devem ser armazenados sem compressão');
    files.set(name, data);
    offset = dataStart + size;
  }

  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50, 'EOCD ausente');
  return files;
}

test('gera .xlsx válido com formatação laranja e branco', () => {
  assert.equal(XLSX_MIME, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  const bytes = makeWorkbookBytes(
    'Inscrições',
    ['Nome', 'E-mail'],
    [
      ['Ana <Souza> & Cia', 'ana@example.com'],
      ['=HYPERLINK("http://x")', 'bia@example.com'],
    ],
  );

  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);

  const files = readStoredZip(bytes);
  for (const required of [
    '[Content_Types].xml',
    '_rels/.rels',
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/worksheets/sheet1.xml',
  ]) {
    assert.ok(files.has(required), 'arquivo ausente: ' + required);
  }

  const styles = decoder.decode(files.get('xl/styles.xml'));
  assert.match(styles, /<fgColor rgb="FFE8502B"\/>/);
  assert.match(styles, /<color rgb="FFFFFFFF"\/>/);
  assert.match(styles, /<fgColor rgb="FFFFFFFF"\/>/);
  assert.match(styles, /<fgColor rgb="FFFFF4F0"\/>/);
  assert.match(styles, /<b\/>/);

  const sheet = decoder.decode(files.get('xl/worksheets/sheet1.xml'));
  assert.match(sheet, /<pane ySplit="1"/);
  assert.match(sheet, /<autoFilter ref="A1:B3"\/>/);
  assert.match(sheet, /Ana &lt;Souza&gt; &amp; Cia/);
  assert.match(sheet, /t="inlineStr" s="2"/);
  assert.match(sheet, /t="inlineStr" s="3"/);
  assert.match(sheet, /&quot;http:\/\/x&quot;/);
});

test('gera planilha vazia sem linhas de dados', () => {
  const bytes = makeWorkbookBytes('Vazia', ['Nome'], []);
  const sheet = decoder.decode(readStoredZip(bytes).get('xl/worksheets/sheet1.xml'));
  assert.match(sheet, /<dimension ref="A1:A1"\/>/);
  assert.match(sheet, /<autoFilter ref="A1:A1"\/>/);
});
