/**
 * Webinar MyFly — recebimento de inscrições
 * ---------------------------------------------------------
 * Este arquivo deve ser colado no editor do Google Apps Script
 * (planilha > Extensões > Apps Script) e publicado como Web App.
 *
 * Contrato de resposta (sempre JSON):
 *   Sucesso:  { ok: true,  code: "CREATED" | "ALREADY_RECORDED", message, id }
 *   Erro:     { ok: false, code, message, fields? }
 *
 * O front-end só exibe confirmação quando recebe ok === true e um id.
 */

var CONFIG = {
  // Opcional. Se o script estiver vinculado à planilha (Extensões > Apps Script),
  // deixe vazio. Para script independente, cole o ID da planilha.
  SPREADSHEET_ID: '',

  SHEET_NAME: 'Inscricoes',
  HEADERS: [
    'Data/Hora',
    'Nome',
    'E-mail',
    'Empresa',
    'Segmento',
    'Cargo',
    'WhatsApp',
    'Consentimento LGPD',
    'ID da inscrição',
    'Origem'
  ],
  SEGMENTOS: ['Varejo', 'Contabilidade', 'Comércio', 'Outro'],
  MIN_FILL_MS: 2500,
  LOCK_TIMEOUT_MS: 15000,
  TIMEZONE: 'America/Sao_Paulo',
  EMAIL_REGEX: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
  ID_REGEX: /^[A-Za-z0-9-]{8,80}$/,
  MAX_LEN: {
    nome: 120,
    email: 254,
    empresa: 120,
    cargo: 100,
    whatsapp: 30,
    segmento: 40
  },
  SPAM_MESSAGE: 'Não foi possível enviar sua inscrição. Recarregue a página e tente novamente.',
  GENERIC_ERROR_MESSAGE: 'Não foi possível registrar sua inscrição agora. Tente novamente em instantes.'
};

/* ---------------------------------------------------------
   Endpoints HTTP
   --------------------------------------------------------- */

function doGet() {
  return json_({
    ok: true,
    service: 'webinar-myfly-inscricoes',
    message: 'Endpoint ativo.'
  });
}

function doPost(e) {
  try {
    var body = parseBody_(e);
    if (!body) {
      return json_({
        ok: false,
        code: 'BAD_REQUEST',
        message: 'Não foi possível ler os dados enviados.'
      });
    }

    // 1) Proteção contra spam: honeypot e tempo mínimo de preenchimento.
    if (String(body.website || '').trim() !== '') {
      return json_({ ok: false, code: 'SPAM', message: CONFIG.SPAM_MESSAGE });
    }
    var elapsedMs = Number(body.elapsedMs);
    if (!isFinite(elapsedMs) || elapsedMs < CONFIG.MIN_FILL_MS) {
      return json_({ ok: false, code: 'SPAM', message: CONFIG.SPAM_MESSAGE });
    }

    // 2) Normalização dos dados.
    var data = {
      nome: cleanText_(body.nome),
      email: cleanText_(body.email).toLowerCase(),
      empresa: cleanText_(body.empresa),
      segmento: cleanText_(body.segmento),
      cargo: cleanText_(body.cargo),
      whatsapp: cleanText_(body.whatsapp),
      consentimento: body.consentimento === true
    };

    var submissionId = cleanText_(body.submissionId);
    if (!CONFIG.ID_REGEX.test(submissionId)) {
      submissionId = Utilities.getUuid();
    }

    // 3) Validação no servidor (nunca confiar apenas no front-end).
    var errors = validate_(data);
    if (Object.keys(errors).length > 0) {
      return json_({
        ok: false,
        code: 'VALIDATION',
        message: 'Revise os campos destacados e tente novamente.',
        fields: errors
      });
    }

    // 4) Gravação com lock para evitar duplicidades em envios simultâneos.
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
      return json_({
        ok: false,
        code: 'BUSY',
        message: 'Muitas inscrições ao mesmo tempo. Tente novamente em alguns segundos.'
      });
    }

    try {
      var sheet = getSheet_();

      // Mesmo ID reenviado (ex.: retry após timeout) => resposta idempotente.
      if (findRow_(sheet, 9, submissionId, false) > 0) {
        return json_({
          ok: true,
          code: 'ALREADY_RECORDED',
          message: 'Inscrição já registrada.',
          id: submissionId
        });
      }

      // E-mail já cadastrado em outra inscrição => bloqueia duplicidade.
      if (findRow_(sheet, 3, data.email, true) > 0) {
        return json_({
          ok: false,
          code: 'DUPLICATE',
          message: 'Este e-mail já está inscrito no webinar.'
        });
      }

      var timestamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'dd/MM/yyyy HH:mm:ss');
      sheet.appendRow([
        timestamp,
        safeCell_(data.nome),
        data.email,
        safeCell_(data.empresa),
        data.segmento,
        safeCell_(data.cargo),
        safeCell_(data.whatsapp),
        'Sim',
        submissionId,
        'Landing page'
      ]);

      return json_({
        ok: true,
        code: 'CREATED',
        message: 'Inscrição registrada com sucesso.',
        id: submissionId
      });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error('Erro ao processar inscrição do Webinar MyFly:', err);
    return json_({
      ok: false,
      code: 'SERVER_ERROR',
      message: CONFIG.GENERIC_ERROR_MESSAGE
    });
  }
}

/* ---------------------------------------------------------
   Validação
   --------------------------------------------------------- */

function validate_(data) {
  var errors = {};

  if (data.nome.length < 2) {
    errors.nome = 'Informe seu nome completo.';
  } else if (data.nome.length > CONFIG.MAX_LEN.nome) {
    errors.nome = 'Informe um nome com no máximo 120 caracteres.';
  }

  if (!data.email) {
    errors.email = 'Informe seu e-mail.';
  } else if (data.email.length > CONFIG.MAX_LEN.email || !CONFIG.EMAIL_REGEX.test(data.email)) {
    errors.email = 'Digite um e-mail válido.';
  }

  if (data.empresa.length < 2) {
    errors.empresa = 'Informe o nome da sua empresa.';
  } else if (data.empresa.length > CONFIG.MAX_LEN.empresa) {
    errors.empresa = 'Informe um nome de empresa com no máximo 120 caracteres.';
  }

  if (CONFIG.SEGMENTOS.indexOf(data.segmento) === -1) {
    errors.segmento = 'Selecione um segmento válido.';
  }

  if (data.cargo.length < 2) {
    errors.cargo = 'Informe seu cargo.';
  } else if (data.cargo.length > CONFIG.MAX_LEN.cargo) {
    errors.cargo = 'Informe um cargo com no máximo 100 caracteres.';
  }

  if (data.whatsapp) {
    var digits = data.whatsapp.replace(/\D/g, '');
    // Aceita número com código do país (+55) ou apenas DDD + número.
    if ((digits.length === 12 || digits.length === 13) && digits.indexOf('55') === 0) {
      digits = digits.slice(2);
    }
    var ddd = Number(digits.slice(0, 2));
    if (
      (digits.length !== 10 && digits.length !== 11) ||
      ddd < 11 || ddd > 99 ||
      data.whatsapp.length > CONFIG.MAX_LEN.whatsapp
    ) {
      errors.whatsapp = 'Digite um WhatsApp válido com DDD.';
    }
  }

  if (!data.consentimento) {
    errors.consentimento = 'É necessário aceitar a Política de Privacidade.';
  }

  return errors;
}

/* ---------------------------------------------------------
   Planilha
   --------------------------------------------------------- */

function getSpreadsheet_() {
  var id = String(CONFIG.SPREADSHEET_ID || '').trim();
  if (id) {
    return SpreadsheetApp.openById(id);
  }
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    return active;
  }
  throw new Error('SPREADSHEET_ID não configurado e script sem planilha vinculada.');
}

function getSheet_() {
  var spreadsheet = getSpreadsheet_();
  var sheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(CONFIG.SHEET_NAME);
  }

  if (sheet.getLastRow() === 0) {
    sheet
      .getRange(1, 1, 1, CONFIG.HEADERS.length)
      .setValues([CONFIG.HEADERS])
      .setFontWeight('bold')
      .setBackground('#FFF4F0')
      .setFontColor('#3A3B3D');
    sheet.setFrozenRows(1);
    sheet.setColumnWidths(1, CONFIG.HEADERS.length, 150);
    sheet.setColumnWidth(3, 240);
    sheet.setColumnWidth(9, 300);
  }

  return sheet;
}

/**
 * Procura um valor em uma coluna (1-based) e retorna o número da linha ou 0.
 */
function findRow_(sheet, column, value, caseInsensitive) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;

  var values = sheet.getRange(2, column, lastRow - 1, 1).getValues();
  var target = String(value);
  var i;

  if (caseInsensitive) {
    target = target.toLowerCase();
    for (i = 0; i < values.length; i++) {
      if (String(values[i][0]).trim().toLowerCase() === target) return i + 2;
    }
  } else {
    for (i = 0; i < values.length; i++) {
      if (String(values[i][0]).trim() === target) return i + 2;
    }
  }

  return 0;
}

/* ---------------------------------------------------------
   Utilitários
   --------------------------------------------------------- */

function parseBody_(e) {
  if (!e || !e.postData || !e.postData.contents) return null;
  try {
    var parsed = JSON.parse(e.postData.contents);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch (err) {
    return null;
  }
}

function cleanText_(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Evita que textos digitados pelo usuário sejam interpretados como fórmulas
 * nas planilhas Google. O apóstrofo inicial não aparece na célula.
 */
function safeCell_(value) {
  var text = String(value === null || value === undefined ? '' : value);
  if (/^[=+\-@]/.test(text)) {
    return "'" + text;
  }
  return text;
}

function json_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setContentType(ContentService.MimeType.JSON);
}
