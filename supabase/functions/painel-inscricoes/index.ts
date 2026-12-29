// Webinar MyFly — cadastro manual pelo painel publicado
// Recebe o POST do painel autenticado (Supabase Auth), confirma que o usuário
// está em public.painel_admins, valida os dados e grava pela função SQL
// registrar_inscricao com origem = mini_app usando a chave de serviço.

const DEFAULT_ALLOWED_ORIGINS = [
  'http://127.0.0.1:5601',
  'http://localhost:5601',
];

const SEGMENTOS = ['Varejo', 'Contabilidade', 'Comércio', 'Outro'];
const ORIGENS_INFORMADAS = [
  'Instagram',
  'WhatsApp',
  'Indicação de alguém',
  'Google',
  'LinkedIn',
  'Facebook',
  'YouTube',
  'Outro',
];
const MIN_FILL_MS = 2500;
const MAX_BODY_BYTES = 20000;
const MAX_ORIGEM_LEAD = 80;
const MAX_ORIGEM_INFORMADA = 80;
const SPAM_MESSAGE = 'Não foi possível enviar sua inscrição. Recarregue a página e tente novamente.';
const GENERIC_ERROR_MESSAGE = 'Não foi possível registrar sua inscrição agora. Tente novamente em instantes.';
const DELETE_ERROR_MESSAGE = 'Não foi possível excluir a inscrição agora. Tente novamente.';
const EVENTO_ERROR_MESSAGE = 'Não foi possível salvar a data do evento agora. Tente novamente.';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX32_REGEX = /^[0-9a-f]{32}$/i;
const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const EVENTO_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,79}$/i;

type InscricaoBody = Record<string, unknown>;

function allowedOrigins(): string[] {
  const raw = Deno.env.get('PANEL_ALLOWED_ORIGINS');
  if (!raw || !raw.trim()) return DEFAULT_ALLOWED_ORIGINS;
  return raw.split(',').map((item) => item.trim().replace(/\/+$/, '')).filter(Boolean);
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info, x-supabase-api-version',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  origin: string | null,
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (origin) Object.assign(headers, corsHeaders(origin));
  return new Response(JSON.stringify(body), { status, headers });
}

function cleanText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeUuid(value: unknown): string | null {
  const raw = cleanText(value).toLowerCase();
  if (UUID_REGEX.test(raw)) return raw;
  if (HEX32_REGEX.test(raw)) {
    return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
  }
  return null;
}

function normalizeEventDate(value: unknown): string | null {
  const match = DATE_REGEX.exec(cleanText(value));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function normalizeEventTime(value: unknown): string | null {
  const match = TIME_REGEX.exec(cleanText(value));
  if (!match) return null;
  return `${match[1]}:${match[2]}`;
}

function normalizeOrigemLead(value: unknown): string | null {
  const cleaned = cleanText(value);
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_ORIGEM_LEAD);
}

function normalizeOrigemInformada(value: unknown): string | null {
  const cleaned = cleanText(value).slice(0, MAX_ORIGEM_INFORMADA);
  if (!cleaned) return null;
  if (ORIGENS_INFORMADAS.includes(cleaned)) return cleaned;
  if (cleaned === 'Outro' || cleaned.startsWith('Outro: ')) return cleaned;
  return null;
}

function serviceKey(): string {
  const direct = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (direct) return direct;

  const raw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const first = Object.values(parsed).find((item) => typeof item === 'string');
        if (typeof first === 'string' && first) return first;
      }
    } catch (_error) {
      // cai no erro abaixo
    }
  }
  throw new Error('Chave de serviço do Supabase não configurada no ambiente da função.');
}

function validate(body: InscricaoBody): Record<string, string> {
  const errors: Record<string, string> = {};
  const nome = cleanText(body.nome);
  const email = cleanText(body.email).toLowerCase();
  const empresa = cleanText(body.empresa);
  const segmento = cleanText(body.segmento);
  const cargo = cleanText(body.cargo);
  const whatsapp = cleanText(body.whatsapp);
  const origemInformadaRaw = cleanText(body.origemInformada);

  if (origemInformadaRaw && !normalizeOrigemInformada(origemInformadaRaw)) {
    errors.origemInformada = 'Selecione como você ficou sabendo do webinar.';
  }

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

  if (whatsapp) {
    if (whatsapp.length > 30) {
      errors.whatsapp = 'Digite um WhatsApp válido com DDD.';
    } else {
      let digits = whatsapp.replace(/\D/g, '');
      if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
        digits = digits.slice(2);
      }
      const ddd = Number(digits.slice(0, 2));
      if ((digits.length !== 10 && digits.length !== 11) || ddd < 11 || ddd > 99) {
        errors.whatsapp = 'Digite um WhatsApp válido com DDD, por exemplo (11) 91234-5678.';
      }
    }
  }

  if (body.consentimento !== true) {
    errors.consentimento = 'É necessário aceitar a Política de Privacidade para continuar.';
  }

  return errors;
}

async function requireAdmin(
  request: Request,
  supabaseUrl: string,
  key: string,
): Promise<{ ok: true; userId: string } | { ok: false; status: number; code: string; message: string }> {
  const authHeader = request.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) {
    return { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Faça login para continuar.' };
  }

  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    method: 'GET',
    headers: {
      'apikey': key,
      'Authorization': `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!userResponse.ok) {
    return { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Sua sessão expirou. Entre novamente.' };
  }

  let user: Record<string, unknown>;
  try {
    user = await userResponse.json();
  } catch (_error) {
    return { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Sua sessão expirou. Entre novamente.' };
  }
  const userId = typeof user.id === 'string' ? user.id : '';
  if (!userId) {
    return { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Sua sessão expirou. Entre novamente.' };
  }

  const adminResponse = await fetch(
    `${supabaseUrl}/rest/v1/painel_admins?user_id=eq.${encodeURIComponent(userId)}&select=user_id&limit=1`,
    {
      method: 'GET',
      headers: {
        'apikey': key,
        'Authorization': `Bearer ${key}`,
        'Accept': 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!adminResponse.ok) {
    console.error('painel-inscricoes: falha ao consultar painel_admins', adminResponse.status);
    return { ok: false, status: 500, code: 'SERVER_ERROR', message: GENERIC_ERROR_MESSAGE };
  }

  let admins: unknown;
  try {
    admins = await adminResponse.json();
  } catch (_error) {
    admins = null;
  }
  if (!Array.isArray(admins) || admins.length === 0) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Seu usuário não tem acesso ao painel.' };
  }

  return { ok: true, userId };
}

Deno.serve(async (request: Request): Promise<Response> => {
  const originHeader = request.headers.get('origin');
  const origin = originHeader ? originHeader.replace(/\/+$/, '') : null;
  const originAllowed = !!origin && allowedOrigins().includes(origin);
  const corsOrigin = originAllowed ? origin : null;

  if (request.method === 'OPTIONS') {
    if (!originAllowed) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: corsHeaders(origin as string) });
  }

  if (request.method !== 'POST') {
    return jsonResponse(
      { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Método não permitido.' },
      405,
      corsOrigin,
    );
  }

  if (!originAllowed) {
    return jsonResponse(
      { ok: false, code: 'ORIGIN_NOT_ALLOWED', message: 'Origem não autorizada.' },
      403,
      null,
    );
  }

  try {
    const key = serviceKey();
    const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
    if (!supabaseUrl) throw new Error('SUPABASE_URL ausente no ambiente da função.');

    const admin = await requireAdmin(request, supabaseUrl, key);
    if (!admin.ok) {
      return jsonResponse(
        { ok: false, code: admin.code, message: admin.message },
        admin.status,
        corsOrigin,
      );
    }

    const declaredLength = Number(request.headers.get('content-length') || '0');
    if (declaredLength > MAX_BODY_BYTES) {
      return jsonResponse(
        { ok: false, code: 'PAYLOAD_TOO_LARGE', message: GENERIC_ERROR_MESSAGE },
        413,
        corsOrigin,
      );
    }

    const rawBody = await request.text();
    if (rawBody.length > MAX_BODY_BYTES) {
      return jsonResponse(
        { ok: false, code: 'PAYLOAD_TOO_LARGE', message: GENERIC_ERROR_MESSAGE },
        413,
        corsOrigin,
      );
    }

    let body: InscricaoBody;
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
      body = parsed as InscricaoBody;
    } catch (_error) {
      return jsonResponse(
        { ok: false, code: 'BAD_REQUEST', message: 'Não foi possível ler os dados enviados.' },
        400,
        corsOrigin,
      );
    }

    if (body.action === 'update-evento') {
      const evento = cleanText(body.evento);
      if (!EVENTO_SLUG_REGEX.test(evento)) {
        return jsonResponse(
          { ok: false, code: 'BAD_REQUEST', message: 'Evento inválido.' },
          400,
          corsOrigin,
        );
      }
      const data = normalizeEventDate(body.data);
      const hora = normalizeEventTime(body.hora);
      if (!data || !hora) {
        return jsonResponse(
          {
            ok: false,
            code: 'BAD_REQUEST',
            message: 'Informe uma data e um horário válidos para o evento.',
          },
          400,
          corsOrigin,
        );
      }

      const updatedAt = new Date().toISOString();
      const upsertResponse = await fetch(
        `${supabaseUrl}/rest/v1/evento_config?on_conflict=evento`,
        {
          method: 'POST',
          headers: {
            'apikey': key,
            'Authorization': `Bearer ${key}`,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Prefer': 'resolution=merge-duplicates,return=representation',
          },
          body: JSON.stringify({
            evento,
            data,
            hora,
            atualizado_em: updatedAt,
          }),
          signal: AbortSignal.timeout(10000),
        },
      );

      if (!upsertResponse.ok) {
        const details = await upsertResponse.text();
        console.error(
          'painel-inscricoes: falha ao salvar data do evento',
          upsertResponse.status,
          details.slice(0, 300),
        );
        return jsonResponse(
          { ok: false, code: 'SERVER_ERROR', message: EVENTO_ERROR_MESSAGE },
          500,
          corsOrigin,
        );
      }

      return jsonResponse(
        {
          ok: true,
          code: 'EVENTO_UPDATED',
          evento: { evento, data, hora, atualizadoEm: updatedAt },
        },
        200,
        corsOrigin,
      );
    }

    if (body.action === 'delete') {
      const id = normalizeUuid(body.id);
      if (!id) {
        return jsonResponse(
          { ok: false, code: 'BAD_REQUEST', message: 'Identificador de inscrição inválido.' },
          400,
          corsOrigin,
        );
      }

      let eventoFilter = '';
      if (body.evento !== undefined) {
        const evento = cleanText(body.evento);
        if (!/^[a-z0-9][a-z0-9-]{0,79}$/i.test(evento)) {
          return jsonResponse(
            { ok: false, code: 'BAD_REQUEST', message: 'Evento da inscrição inválido.' },
            400,
            corsOrigin,
          );
        }
        eventoFilter = `&evento=eq.${encodeURIComponent(evento)}`;
      }

      const deleteResponse = await fetch(`${supabaseUrl}/rest/v1/inscricoes?id=eq.${id}${eventoFilter}`, {
        method: 'DELETE',
        headers: {
          'apikey': key,
          'Authorization': `Bearer ${key}`,
          'Accept': 'application/json',
          'Prefer': 'return=representation',
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!deleteResponse.ok) {
        const details = await deleteResponse.text();
        console.error(
          'painel-inscricoes: falha ao excluir inscrição',
          deleteResponse.status,
          details.slice(0, 300),
        );
        return jsonResponse(
          { ok: false, code: 'SERVER_ERROR', message: DELETE_ERROR_MESSAGE },
          500,
          corsOrigin,
        );
      }

      let deleted: unknown;
      try {
        deleted = await deleteResponse.json();
      } catch (_error) {
        deleted = null;
      }
      if (!Array.isArray(deleted) || deleted.length === 0) {
        return jsonResponse(
          { ok: false, code: 'NOT_FOUND', message: 'Inscrição não encontrada ou já excluída.' },
          404,
          corsOrigin,
        );
      }

      return jsonResponse({ ok: true, code: 'DELETED', id }, 200, corsOrigin);
    }

    // Anti-spam: honeypot invisível e tempo mínimo de preenchimento.
    if (cleanText(body.website) !== '') {
      return jsonResponse({ ok: false, code: 'SPAM', message: SPAM_MESSAGE }, 400, corsOrigin);
    }
    const elapsedMs = Number(body.elapsedMs);
    if (!Number.isFinite(elapsedMs) || elapsedMs < MIN_FILL_MS) {
      return jsonResponse({ ok: false, code: 'SPAM', message: SPAM_MESSAGE }, 400, corsOrigin);
    }

    const submissionId = normalizeUuid(body.submissionId);
    if (!submissionId) {
      return jsonResponse(
        {
          ok: false,
          code: 'BAD_REQUEST',
          message: 'Não foi possível identificar o envio. Recarregue a página e tente novamente.',
        },
        400,
        corsOrigin,
      );
    }

    const errors = validate(body);
    if (Object.keys(errors).length > 0) {
      return jsonResponse(
        {
          ok: false,
          code: 'VALIDATION',
          message: 'Revise os campos destacados e tente novamente.',
          fields: errors,
        },
        422,
        corsOrigin,
      );
    }

    const rpcResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/registrar_inscricao`, {
      method: 'POST',
      headers: {
        'apikey': key,
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        p_submission_id: submissionId,
        p_nome: cleanText(body.nome),
        p_email: cleanText(body.email).toLowerCase(),
        p_empresa: cleanText(body.empresa),
        p_segmento: cleanText(body.segmento),
        p_cargo: cleanText(body.cargo),
        p_whatsapp: cleanText(body.whatsapp),
        p_consentimento: body.consentimento === true,
        p_origem: 'mini_app',
        p_origem_lead: normalizeOrigemLead(body.origemLead),
        p_origem_informada: normalizeOrigemInformada(body.origemInformada),
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!rpcResponse.ok) {
      const details = await rpcResponse.text();
      console.error('painel-inscricoes: falha no RPC registrar_inscricao', rpcResponse.status, details.slice(0, 300));
      return jsonResponse(
        { ok: false, code: 'SERVER_ERROR', message: GENERIC_ERROR_MESSAGE },
        500,
        corsOrigin,
      );
    }

    const result = await rpcResponse.json();
    if (result && result.ok === true && typeof result.id === 'string' && result.id.trim() !== '') {
      return jsonResponse(result, 200, corsOrigin);
    }
    if (result && result.code === 'VALIDATION') {
      return jsonResponse(result, 422, corsOrigin);
    }
    if (result && result.code === 'DUPLICATE') {
      return jsonResponse(result, 409, corsOrigin);
    }
    if (result && result.code === 'BAD_REQUEST') {
      return jsonResponse(result, 400, corsOrigin);
    }

    console.error('painel-inscricoes: resposta inesperada do RPC', JSON.stringify(result).slice(0, 300));
    return jsonResponse(
      { ok: false, code: 'INVALID_RESPONSE', message: GENERIC_ERROR_MESSAGE },
      502,
      corsOrigin,
    );
  } catch (error) {
    console.error('painel-inscricoes: erro interno', error instanceof Error ? error.message : String(error));
    return jsonResponse(
      { ok: false, code: 'SERVER_ERROR', message: GENERIC_ERROR_MESSAGE },
      500,
      corsOrigin,
    );
  }
});
