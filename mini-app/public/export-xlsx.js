/* =========================================================
   Webinar MyFly — gerador de planilha Excel (.xlsx)
   Office Open XML mínimo, sem dependências externas.
   Cabeçalho laranja (#E8502B) com texto branco; linhas em
   branco e laranja claro; bordas suaves; colunas ajustadas.
   ========================================================= */

(function (root) {
  'use strict';

  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var ORANGE = 'FFE8502B';
  var WHITE = 'FFFFFFFF';
  var ORANGE_SOFT = 'FFFFF4F0';
  var INK = 'FF3A3B3D';
  var BORDER = 'FFF3C7B8';

  var encoder = new TextEncoder();

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function concatParts(parts) {
    var total = 0;
    parts.forEach(function (part) {
      total += part.length;
    });
    var out = new Uint8Array(total);
    var offset = 0;
    parts.forEach(function (part) {
      out.set(part, offset);
      offset += part.length;
    });
    return out;
  }

  function makeZip(files) {
    var now = new Date();
    var dosTime = ((now.getHours() & 31) << 11) |
      ((now.getMinutes() & 63) << 5) |
      (Math.floor(now.getSeconds() / 2) & 31);
    var dosDate = (((now.getFullYear() - 1980) & 127) << 9) |
      (((now.getMonth() + 1) & 15) << 5) |
      (now.getDate() & 31);

    var localParts = [];
    var centralParts = [];
    var offset = 0;

    files.forEach(function (file) {
      var nameBytes = encoder.encode(file.name);
      var data = file.data;
      var crc = crc32(data);

      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      localParts.push(local, data);

      var central = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);
      centralParts.push(central);

      offset += local.length + data.length;
    });

    var centralSize = 0;
    centralParts.forEach(function (part) {
      centralSize += part.length;
    });

    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return concatParts(localParts.concat(centralParts, [eocd]));
  }

  function escapeXml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function columnName(index) {
    var name = '';
    var n = index + 1;
    while (n > 0) {
      var rem = (n - 1) % 26;
      name = String.fromCharCode(65 + rem) + name;
      n = Math.floor((n - 1) / 26);
    }
    return name;
  }

  function sanitizeSheetName(value) {
    var name = String(value || '').replace(/[\[\]:*?\/\\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) name = 'Planilha';
    return name.slice(0, 31);
  }

  function stylesXml() {
    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '<fonts count="2">',
      '<font><sz val="11"/><color rgb="' + INK + '"/><name val="Calibri"/><family val="2"/></font>',
      '<font><b/><sz val="11"/><color rgb="' + WHITE + '"/><name val="Calibri"/><family val="2"/></font>',
      '</fonts>',
      '<fills count="5">',
      '<fill><patternFill patternType="none"/></fill>',
      '<fill><patternFill patternType="gray125"/></fill>',
      '<fill><patternFill patternType="solid"><fgColor rgb="' + ORANGE + '"/><bgColor indexed="64"/></patternFill></fill>',
      '<fill><patternFill patternType="solid"><fgColor rgb="' + WHITE + '"/><bgColor indexed="64"/></patternFill></fill>',
      '<fill><patternFill patternType="solid"><fgColor rgb="' + ORANGE_SOFT + '"/><bgColor indexed="64"/></patternFill></fill>',
      '</fills>',
      '<borders count="2">',
      '<border><left/><right/><top/><bottom/><diagonal/></border>',
      '<border><left style="thin"><color rgb="' + BORDER + '"/></left><right style="thin"><color rgb="' + BORDER + '"/></right><top style="thin"><color rgb="' + BORDER + '"/></top><bottom style="thin"><color rgb="' + BORDER + '"/></bottom><diagonal/></border>',
      '</borders>',
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
      '<cellXfs count="4">',
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="0"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="0"/></xf>',
      '</cellXfs>',
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
      '<dxfs count="0"/>',
      '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>',
      '</styleSheet>'
    ].join('');
  }

  function sheetXml(columns, rows) {
    var cols = Array.isArray(columns) ? columns.map(function (item) {
      return String(item === null || item === undefined ? '' : item);
    }) : [];
    var data = Array.isArray(rows) ? rows : [];
    var colCount = Math.max(1, cols.length);

    var widths = [];
    for (var c = 0; c < colCount; c++) {
      var maxLen = String(cols[c] || '').length;
      for (var r = 0; r < data.length; r++) {
        var raw = data[r] && data[r][c] !== undefined && data[r][c] !== null ? data[r][c] : '';
        var len = String(raw).length;
        if (len > maxLen) maxLen = len;
      }
      widths.push(Math.min(48, Math.max(12, maxLen + 2)));
    }

    var lastCol = columnName(colCount - 1);
    var lastRow = data.length + 1;
    var parts = [];
    parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
    parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
    parts.push('<dimension ref="A1:' + lastCol + lastRow + '"/>');
    parts.push('<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>');
    parts.push('<sheetFormatPr defaultRowHeight="18"/>');
    parts.push('<cols>');
    widths.forEach(function (width, index) {
      parts.push('<col min="' + (index + 1) + '" max="' + (index + 1) + '" width="' + width + '" customWidth="1"/>');
    });
    parts.push('</cols>');
    parts.push('<sheetData>');

    parts.push('<row r="1" ht="26" customHeight="1">');
    for (var h = 0; h < colCount; h++) {
      parts.push('<c r="' + columnName(h) + '1" t="inlineStr" s="1"><is><t xml:space="preserve">' + escapeXml(cols[h] || '') + '</t></is></c>');
    }
    parts.push('</row>');

    for (var i = 0; i < data.length; i++) {
      var rowNumber = i + 2;
      var style = i % 2 === 0 ? '2' : '3';
      parts.push('<row r="' + rowNumber + '">');
      for (var j = 0; j < colCount; j++) {
        var value = data[i] && data[i][j] !== undefined && data[i][j] !== null ? data[i][j] : '';
        parts.push('<c r="' + columnName(j) + rowNumber + '" t="inlineStr" s="' + style + '"><is><t xml:space="preserve">' + escapeXml(value) + '</t></is></c>');
      }
      parts.push('</row>');
    }

    parts.push('</sheetData>');
    parts.push('<autoFilter ref="A1:' + lastCol + lastRow + '"/>');
    parts.push('</worksheet>');
    return parts.join('');
  }

  function makeWorkbookBytes(sheetName, columns, rows) {
    var name = sanitizeSheetName(sheetName);
    var files = [
      {
        name: '[Content_Types].xml',
        text: [
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
          '<Default Extension="xml" ContentType="application/xml"/>',
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
          '</Types>'
        ].join('')
      },
      {
        name: '_rels/.rels',
        text: [
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
          '</Relationships>'
        ].join('')
      },
      {
        name: 'xl/workbook.xml',
        text: [
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
          '<sheets><sheet name="' + escapeXml(name) + '" sheetId="1" r:id="rId1"/></sheets>',
          '</workbook>'
        ].join('')
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        text: [
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
          '</Relationships>'
        ].join('')
      },
      {
        name: 'xl/styles.xml',
        text: stylesXml()
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        text: sheetXml(columns, rows)
      }
    ];

    return makeZip(files.map(function (file) {
      return { name: file.name, data: encoder.encode(file.text) };
    }));
  }

  function makeWorkbookBlob(sheetName, columns, rows) {
    return new Blob([makeWorkbookBytes(sheetName, columns, rows)], { type: XLSX_MIME });
  }

  var api = Object.freeze({
    XLSX_MIME: XLSX_MIME,
    makeWorkbookBytes: makeWorkbookBytes,
    makeWorkbookBlob: makeWorkbookBlob
  });

  root.MyFlyXlsx = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
