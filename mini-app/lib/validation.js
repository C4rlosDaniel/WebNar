'use strict';

const SEGMENTOS = Object.freeze(['Varejo', 'Contabilidade', 'Comércio', 'Outro']);
const ORIGENS_INFORMADAS = Object.freeze([
  'Instagram',
  'WhatsApp',
  'Indicação de alguém',
  'Google',
  'LinkedIn',
  'Facebook',
  'YouTube',
  'Outro',
]);
const ORIGENS = Object.freeze(['site', 'mini_app']);
const EVENTO_PADRAO = 'webinar-myfly-2026-12-25';
const MIN_FILL_MS = 2500;

const MENSAGENS = Object.freeze({
  spam: 'Não foi possível enviar sua inscrição. Recarregue a página e tente novamente.',
  generica: 'Não foi possível registrar sua inscrição agora. Tente novamente em instantes.',
  bodyInvalido: 'Não foi possível ler os dados enviados.',
  envioInvalido: 'Não foi possível identificar o envio. Recarregue a página e tente novamente.',
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX32_REGEX = /^[0-9a-f]{32}$/i;

function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeUuid(value) {
  const raw = cleanText(value).toLowerCase();
  if (UUID_REGEX.test(raw)) return raw;
  if (HEX32_REGEX.test(raw)) {
    return [
      raw.slice(0, 8),
      raw.slice(8, 12),
      raw.slice(12, 16),
      raw.slice(16, 20),
      raw.slice(20),
    ].join('-');
  }
  return null;
}

function normalizeOrigemLead(value) {
  const cleaned = cleanText(value);
  if (!cleaned) return '';
  return cleaned.slice(0, 80);
}

function normalizeOrigemInformada(value) {
  const cleaned = cleanText(value);
  if (!cleaned) return '';
  const limited = cleaned.slice(0, 80);
  if (ORIGENS_INFORMADAS.includes(limited)) return limited;
  if (limited === 'Outro' || limited.startsWith('Outro: ')) return limited;
  return null;
}

function normalizeWhatsapp(value) {
  const raw = cleanText(value);
  if (!raw) return '';
  if (raw.length > 30) return null;
  let digits = raw.replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  const ddd = Number(digits.slice(0, 2));
  if ((digits.length !== 10 && digits.length !== 11) || ddd < 11 || ddd > 99) return null;
  return digits;
}

function validateFields(input) {
  const errors = {};
  const nome = cleanText(input.nome);
  const email = cleanText(input.email).toLowerCase();
  const empresa = cleanText(input.empresa);
  const segmento = cleanText(input.segmento);
  const cargo = cleanText(input.cargo);
  const whatsappRaw = cleanText(input.whatsapp);
  const origemLead = normalizeOrigemLead(input.origemLead);
  const origemInformadaRaw = cleanText(input.origemInformada);
  let origemInformada = '';

  if (nome.length < 2) errors.nome = 'Informe seu nome completo.';
  else if (nome.length > 120) errors.nome = 'Informe um nome com no máximo 120 caracteres.';

  if (!email) errors.email = 'Informe seu e-mail.';
  else if (email.length > 254 || !EMAIL_REGEX.test(email)) {
    errors.email = 'Digite um e-mail válido, como nome@empresa.com.br.';
  }

  if (empresa.length < 2) errors.empresa = 'Informe o nome da sua empresa.';
  else if (empresa.length > 120) errors.empresa = 'Informe um nome de empresa com no máximo 120 caracteres.';

  if (!SEGMENTOS.includes(segmento)) errors.segmento = 'Selecione o segmento da sua empresa.';

  if (cargo.length < 2) errors.cargo = 'Informe seu cargo.';
  else if (cargo.length > 100) errors.cargo = 'Informe um cargo com no máximo 100 caracteres.';

  let whatsapp = '';
  if (whatsappRaw) {
    const normalized = normalizeWhatsapp(whatsappRaw);
    if (normalized === null) {
      errors.whatsapp = 'Digite um WhatsApp válido com DDD, por exemplo (11) 91234-5678.';
    } else {
      whatsapp = normalized;
    }
  }

  if (origemInformadaRaw) {
    const normalized = normalizeOrigemInformada(origemInformadaRaw);
    if (normalized === null) {
      errors.origemInformada = 'Selecione como você ficou sabendo do webinar.';
    } else {
      origemInformada = normalized;
    }
  }

  if (input.consentimento !== true) {
    errors.consentimento = 'É necessário aceitar a Política de Privacidade para continuar.';
  }

  return {
    errors,
    data: {
      nome,
      email,
      empresa,
      segmento,
      cargo,
      whatsapp,
      consentimento: true,
      origemLead,
      origemInformada,
    },
  };
}

/**
 * Valida o corpo recebido pelo mini app (mesmas regras da Edge Function do site).
 * Retorna { ok: true, data } ou { ok: false, status, body }.
 */
function validateRegistration(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      ok: false,
      status: 400,
      body: { ok: false, code: 'BAD_REQUEST', message: MENSAGENS.bodyInvalido },
    };
  }

  if (cleanText(body.website) !== '') {
    return { ok: false, status: 400, body: { ok: false, code: 'SPAM', message: MENSAGENS.spam } };
  }

  const elapsedMs = Number(body.elapsedMs);
  if (!Number.isFinite(elapsedMs) || elapsedMs < MIN_FILL_MS) {
    return { ok: false, status: 400, body: { ok: false, code: 'SPAM', message: MENSAGENS.spam } };
  }

  const submissionId = normalizeUuid(body.submissionId);
  if (!submissionId) {
    return {
      ok: false,
      status: 400,
      body: { ok: false, code: 'BAD_REQUEST', message: MENSAGENS.envioInvalido },
    };
  }

  const { errors, data } = validateFields(body);
  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      status: 422,
      body: {
        ok: false,
        code: 'VALIDATION',
        message: 'Revise os campos destacados e tente novamente.',
        fields: errors,
      },
    };
  }

  return {
    ok: true,
    data: {
      submissionId,
      ...data,
    },
  };
}

function mapRpcResult(result) {
  if (result && result.ok === true && typeof result.id === 'string' && result.id.trim() !== '') {
    return { status: 200, body: result };
  }
  if (result && result.code === 'VALIDATION') return { status: 422, body: result };
  if (result && result.code === 'DUPLICATE') return { status: 409, body: result };
  if (result && result.code === 'BAD_REQUEST') return { status: 400, body: result };
  return {
    status: 502,
    body: { ok: false, code: 'INVALID_RESPONSE', message: MENSAGENS.generica },
  };
}

module.exports = {
  SEGMENTOS,
  ORIGENS_INFORMADAS,
  ORIGENS,
  EVENTO_PADRAO,
  MIN_FILL_MS,
  MENSAGENS,
  cleanText,
  normalizeUuid,
  normalizeOrigemLead,
  normalizeOrigemInformada,
  normalizeWhatsapp,
  validateFields,
  validateRegistration,
  mapRpcResult,
};
