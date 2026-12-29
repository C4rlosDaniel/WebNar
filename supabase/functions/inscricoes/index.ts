// Webinar AGR — endpoint público de inscrições
// Recebe o POST da landing page, valida, aplica as proteções anti-spam e grava
// no Supabase pela função SQL registrar_inscricao usando a chave de serviço.
// Após uma inscrição nova, envia o e-mail de confirmação pelo Resend.
// A chave de serviço e a chave do Resend nunca são enviadas ao navegador.

const DEFAULT_ALLOWED_ORIGINS = [
  'http://127.0.0.1:5500',
  'http://localhost:5500',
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
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_DOMAIN_ERROR_MESSAGE =
  'O domínio deste e-mail não parece existir. Confira o endereço digitado.';
const DNS_TIMEOUT_MS = 2500;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX32_REGEX = /^[0-9a-f]{32}$/i;

const RESEND_API_URL = 'https://api.resend.com/emails';
const EMAIL_FROM_PADRAO = 'Webinar AGR <comercial@myfly.store>';
const EMAIL_REPLY_TO_PADRAO = 'comercial@myfly.store';
const EMAIL_TIMEOUT_MS = 6000;
const EVENTO_SLUG_PADRAO = 'webinar-myfly-2026-12-25';
const EVENTO_PADRAO: EventoInfo = { data: '2027-01-06', hora: '17:00' };
const MEET_URL = 'https://meet.google.com/wen-bsqt-giv';
const EVENTO_TITULO = 'Webinar - Reforma Tributária Hiper';
const EVENTO_DURACAO_MIN = 60;
const DIAS_SEMANA = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
];
const MESES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

type InscricaoBody = Record<string, unknown>;
type EventoInfo = { data: string; hora: string };
type EmailParams = {
  nome: string;
  email: string;
  submissionId: string;
  supabaseUrl: string;
};
type EmailSendResult = { enviado: boolean; id: string | null };
type DnsResult = { status: number; hasAnswer: boolean };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeEventoConfig(data: unknown, hora: unknown): EventoInfo | null {
  const dataLimpa = cleanText(data);
  const horaLimpa = cleanText(hora);
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataLimpa);
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(horaLimpa);
  if (!dateMatch || !timeMatch) return null;
  const ano = Number(dateMatch[1]);
  const mes = Number(dateMatch[2]);
  const dia = Number(dateMatch[3]);
  const check = new Date(Date.UTC(ano, mes - 1, dia));
  if (
    check.getUTCFullYear() !== ano ||
    check.getUTCMonth() !== mes - 1 ||
    check.getUTCDate() !== dia
  ) {
    return null;
  }
  return {
    data: `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`,
    hora: `${timeMatch[1]}:${timeMatch[2]}`,
  };
}

async function fetchEvento(supabaseUrl: string): Promise<EventoInfo> {
  const slug = (Deno.env.get('WEBINAR_EVENTO') || EVENTO_SLUG_PADRAO).trim();
  if (!supabaseUrl || !slug) return EVENTO_PADRAO;
  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/evento_config?evento=eq.${encodeURIComponent(slug)}&select=data,hora&limit=1`,
      {
        headers: {
          'apikey': serviceKey(),
          'Authorization': `Bearer ${serviceKey()}`,
          'Accept': 'application/json',
        },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!response.ok) return EVENTO_PADRAO;
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length === 0) return EVENTO_PADRAO;
    return normalizeEventoConfig(rows[0]?.data, rows[0]?.hora) || EVENTO_PADRAO;
  } catch (_error) {
    return EVENTO_PADRAO;
  }
}

function formatHoraEvento(hora: string): string {
  const horas = Number(hora.slice(0, 2));
  const minutos = hora.slice(3, 5);
  return minutos === '00' ? `${horas}h` : `${horas}h${minutos}`;
}

function formatEventoLongo(evento: EventoInfo): string {
  const [ano, mes, dia] = evento.data.split('-').map(Number);
  const check = new Date(Date.UTC(ano, mes - 1, dia));
  const diaSemana = DIAS_SEMANA[check.getUTCDay()] || '';
  return `${diaSemana}, ${dia} de ${MESES[mes - 1] || ''} de ${ano}, às ${formatHoraEvento(evento.hora)} (horário de Brasília)`;
}

function normalizeUrl(value: string | undefined): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString();
  } catch (_error) {
    // URL inválida: ignora o botão.
  }
  return null;
}

function allowedOrigins(): string[] {
  const raw = Deno.env.get('ALLOWED_ORIGINS');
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

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function eventoStartUtc(evento: EventoInfo): Date {
  const [ano, mes, dia] = evento.data.split('-').map(Number);
  const [hora, minuto] = evento.hora.split(':').map(Number);
  // Horário de Brasília (UTC-3, sem horário de verão).
  return new Date(Date.UTC(ano, mes - 1, dia, hora + 3, minuto, 0));
}

function formatIcsUtc(date: Date): string {
  return date.getUTCFullYear() +
    pad2(date.getUTCMonth() + 1) +
    pad2(date.getUTCDate()) + 'T' +
    pad2(date.getUTCHours()) +
    pad2(date.getUTCMinutes()) +
    pad2(date.getUTCSeconds()) + 'Z';
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function buildGoogleCalendarUrl(evento: EventoInfo): string {
  const start = eventoStartUtc(evento);
  const end = new Date(start.getTime() + EVENTO_DURACAO_MIN * 60 * 1000);
  const dates = formatIcsUtc(start) + '/' + formatIcsUtc(end);
  const details = 'Participe pelo Google Meet: ' + MEET_URL + '\n\nWebinar AGR - Reforma Tributária Hiper';
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: EVENTO_TITULO,
    dates,
    details,
    location: MEET_URL,
    ctz: 'America/Sao_Paulo',
  });
  return 'https://calendar.google.com/calendar/render?' + params.toString();
}

function buildIcs(evento: EventoInfo): string {
  const start = eventoStartUtc(evento);
  const end = new Date(start.getTime() + EVENTO_DURACAO_MIN * 60 * 1000);
  const dtstamp = formatIcsUtc(new Date());
  const uid = 'webinar-agr-' + evento.data.replace(/-/g, '') + '@myfly.store';
  const description = 'Participe pelo Google Meet: ' + MEET_URL + '\n\nWebinar AGR - Reforma Tributária Hiper';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AGR//Webinar AGR//PT-BR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + dtstamp,
    'DTSTART:' + formatIcsUtc(start),
    'DTEND:' + formatIcsUtc(end),
    'SUMMARY:' + escapeIcsText(EVENTO_TITULO),
    'DESCRIPTION:' + escapeIcsText(description),
    'LOCATION:' + escapeIcsText(MEET_URL),
    'URL:' + escapeIcsText(MEET_URL),
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n') + '\r\n';
}

function utf8ToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function buildEmailHtml(params: {
  primeiroNome: string;
  dataLonga: string;
  replyTo: string;
  webinarUrl: string | null;
  calendarUrl: string;
}): string {
  const nome = escapeHtml(params.primeiroNome);
  const data = escapeHtml(params.dataLonga);
  const replyTo = escapeHtml(params.replyTo);
  const replyToHref = escapeHtml(`mailto:${params.replyTo}`);
  const botao = params.webinarUrl
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;">
                <tr>
                  <td>
                    <a href="${escapeHtml(params.webinarUrl)}" target="_blank" rel="noopener" style="display:inline-block;background-color:#1F3D9E;color:#ffffff;font-size:15px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:8px;">Acessar o webinar</a>
                  </td>
                </tr>
              </table>`
    : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inscrição confirmada - Webinar AGR</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f4;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f4f4f4;">Sua vaga no Webinar AGR está garantida. O imposto vai mudar, seu sistema também.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f4f4;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e6e6e6;border-radius:12px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;color:#17286B;">
          <tr>
            <td style="background-color:#1F3D9E;padding:22px 28px;color:#ffffff;font-size:20px;font-weight:bold;letter-spacing:0.2px;border-bottom:4px solid #22D33A;">Webinar AGR</td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px;">
              <h1 style="margin:0 0 16px;font-size:24px;line-height:1.25;color:#17286B;">Inscrição confirmada!</h1>
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#17286B;">Olá, ${nome}!</p>
              <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#17286B;">Sua vaga no <strong>Webinar AGR</strong> está garantida. O imposto vai mudar, seu sistema também, e neste encontro você vai entender como se preparar.</p>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;">
                <tr>
                  <td style="background-color:#F5F7FC;border-left:4px solid #22D33A;border-radius:8px;padding:14px 16px;font-size:15px;line-height:1.6;color:#17286B;">
                    <strong style="color:#1F3D9E;">Data e horário</strong><br>${data}
                    <br><br>
                    <strong style="color:#1F3D9E;">Como participar (Google Meet)</strong><br>
                    <a href="https://meet.google.com/wen-bsqt-giv" style="color:#1F3D9E;text-decoration:underline;">https://meet.google.com/wen-bsqt-giv</a>
                  </td>
                </tr>
              </table>

              <p style="margin:0 0 14px;font-size:16px;line-height:1.4;color:#17286B;font-weight:bold;">O que vamos ver</p>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px;">
                <tr>
                  <td style="padding:12px 0;border-top:1px solid #e8ecf5;">
                    <p style="margin:0 0 4px;font-size:13px;font-weight:bold;color:#1F3D9E;letter-spacing:0.04em;">01. A reforma em 2027</p>
                    <p style="margin:0;font-size:14px;line-height:1.6;color:#17286B;">O que muda nos tributos sobre o consumo e quais são as datas.</p>
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0;border-top:1px solid #e8ecf5;">
                    <p style="margin:0 0 4px;font-size:13px;font-weight:bold;color:#1F3D9E;letter-spacing:0.04em;">02. Documentos fiscais</p>
                    <p style="margin:0;font-size:14px;line-height:1.6;color:#17286B;">O que passa a aparecer nas notas e quando isso vale para cada regime.</p>
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0 16px;border-top:1px solid #e8ecf5;border-bottom:1px solid #e8ecf5;">
                    <p style="margin:0 0 4px;font-size:13px;font-weight:bold;color:#1F3D9E;letter-spacing:0.04em;">03. Emissão no Hiper</p>
                    <p style="margin:0;font-size:14px;line-height:1.6;color:#17286B;">Demonstração ao vivo no sistema, do cadastro à nota emitida.</p>
                  </td>
                </tr>
              </table>

              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">
                <tr>
                  <td>
                    <a href="${escapeHtml(params.calendarUrl)}" target="_blank" rel="noopener" style="display:inline-block;background-color:#1F3D9E;color:#ffffff;font-size:15px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:8px;">Adicionar ao Google Agenda</a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 14px;font-size:13px;line-height:1.6;color:#5a678a;">Também enviamos um arquivo <strong>webinar-agr.ics</strong> em anexo para adicionar ao Outlook, Apple Agenda ou outro calendário.</p>
              ${botao}
              <p style="margin:18px 0 14px;font-size:15px;line-height:1.6;color:#17286B;">Se precisar falar com a equipe, responda este e-mail ou escreva para <a href="${replyToHref}" style="color:#1F3D9E;text-decoration:underline;">${replyTo}</a>.</p>
              <p style="margin:0;font-size:15px;line-height:1.6;color:#17286B;">Até o webinar!<br><strong>Equipe AGR</strong></p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#fafafa;border-top:1px solid #eeeeee;padding:16px 28px;color:#777777;font-size:12px;line-height:1.5;">Você recebeu este e-mail porque se inscreveu no Webinar AGR.</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildEmailText(params: {
  primeiroNome: string;
  dataLonga: string;
  replyTo: string;
  webinarUrl: string | null;
  calendarUrl: string;
}): string {
  const linhas = [
    'Inscrição confirmada!',
    '',
    `Olá, ${params.primeiroNome}!`,
    '',
    'Sua vaga no Webinar AGR está garantida. O imposto vai mudar, seu sistema também, e neste encontro você vai entender como se preparar.',
    '',
    'Data e horário',
    params.dataLonga,
    '',
    'Como participar (Google Meet)',
    'Link da videochamada: https://meet.google.com/wen-bsqt-giv',
    '',
    'O que vamos ver',
    '',
    '01. A reforma em 2027',
    'O que muda nos tributos sobre o consumo e quais são as datas.',
    '',
    '02. Documentos fiscais',
    'O que passa a aparecer nas notas e quando isso vale para cada regime.',
    '',
    '03. Emissão no Hiper',
    'Demonstração ao vivo no sistema, do cadastro à nota emitida.',
  ];
  if (params.webinarUrl) {
    linhas.push('', `Acessar o webinar: ${params.webinarUrl}`);
  }
  linhas.push(
    '',
    `Adicionar ao Google Agenda: ${params.calendarUrl}`,
    'Também enviamos um arquivo webinar-agr.ics em anexo para adicionar ao Outlook, Apple Agenda ou outro calendário.',
    '',
    `Se precisar falar com a equipe, responda este e-mail ou escreva para ${params.replyTo}.`,
    '',
    'Até o webinar!',
    'Equipe AGR',
  );
  return linhas.join('\n');
}

async function resolveDns(name: string, type: 'MX' | 'A' | 'AAAA'): Promise<DnsResult | null> {
  try {
    const response = await fetch(
      `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
      {
        headers: { 'Accept': 'application/dns-json' },
        signal: AbortSignal.timeout(DNS_TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    if (!data || typeof data.Status !== 'number') return null;
    const answers = Array.isArray(data.Answer) ? data.Answer : [];
    return { status: data.Status, hasAnswer: answers.length > 0 };
  } catch (_error) {
    return null;
  }
}

// Valida se o domínio do e-mail existe e aceita mensagens (MX, ou A/AAAA como fallback).
// Qualquer falha/indisponibilidade do DNS devolve true (fail-open) para não bloquear inscrições legítimas.
async function emailDomainAcceptsMail(email: string): Promise<boolean> {
  const at = email.lastIndexOf('@');
  if (at <= 0) return true;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.+$/, '');
  if (!domain || !domain.includes('.') || !/^[a-z0-9.-]+$/.test(domain)) return false;

  const mx = await resolveDns(domain, 'MX');
  if (!mx) return true;
  if (mx.status === 3) return false;
  if (mx.status !== 0) return true;
  if (mx.hasAnswer) return true;

  // RFC 5321: sem registro MX, tenta entrega pelo endereço do próprio domínio.
  const a = await resolveDns(domain, 'A');
  if (!a) return true;
  if (a.status === 3) return false;
  if (a.status !== 0) return true;
  if (a.hasAnswer) return true;

  const aaaa = await resolveDns(domain, 'AAAA');
  if (!aaaa) return true;
  if (aaaa.status === 3) return false;
  if (aaaa.status !== 0) return true;
  return aaaa.hasAnswer;
}

async function registrarStatusEmail(params: {
  supabaseUrl: string;
  inscricaoId: string;
  emailId?: string | null;
  status: 'enviado' | 'falhou';
}): Promise<void> {
  try {
    const payload: Record<string, unknown> = {
      email_status: params.status,
      email_status_atualizado_em: new Date().toISOString(),
    };
    if (params.emailId) payload.email_provedor_id = params.emailId;

    const response = await fetch(
      `${params.supabaseUrl}/rest/v1/inscricoes?id=eq.${encodeURIComponent(params.inscricaoId)}`,
      {
        method: 'PATCH',
        headers: {
          'apikey': serviceKey(),
          'Authorization': `Bearer ${serviceKey()}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) {
      const details = await response.text();
      console.error(
        'inscricoes: falha ao gravar status do e-mail',
        response.status,
        details.slice(0, 300),
      );
    }
  } catch (error) {
    console.error(
      'inscricoes: erro ao gravar status do e-mail',
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function enviarEmailConfirmacao(params: EmailParams): Promise<EmailSendResult> {
  const apiKey = (Deno.env.get('RESEND_API_KEY') || '').trim();
  if (!apiKey) {
    console.warn('inscricoes: RESEND_API_KEY ausente; e-mail de confirmação não enviado.');
    return { enviado: false, id: null };
  }

  const from = (Deno.env.get('EMAIL_FROM') || EMAIL_FROM_PADRAO).trim();
  const replyTo = (Deno.env.get('EMAIL_REPLY_TO') || EMAIL_REPLY_TO_PADRAO).trim();
  const webinarUrl = normalizeUrl(Deno.env.get('WEBINAR_URL'));
  const evento = await fetchEvento(params.supabaseUrl);
  const dataLonga = formatEventoLongo(evento);
  const nome = cleanText(params.nome);
  const primeiroNomeBruto = (nome.split(/\s+/)[0] || nome).slice(0, 60);
  const primeiroNome = primeiroNomeBruto
    ? primeiroNomeBruto.charAt(0).toUpperCase() + primeiroNomeBruto.slice(1).toLowerCase()
    : 'Participante';
  const calendarUrl = buildGoogleCalendarUrl(evento);
  const icsContent = utf8ToBase64(buildIcs(evento));
  const conteudo = { primeiroNome, dataLonga, replyTo, webinarUrl, calendarUrl };

  try {
    const response = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': params.submissionId,
      },
      body: JSON.stringify({
        from,
        to: [params.email],
        reply_to: replyTo,
        subject: 'Inscrição confirmada: Webinar AGR em 06/01, às 17h',
        html: buildEmailHtml(conteudo),
        text: buildEmailText(conteudo),
        attachments: [
          {
            filename: 'webinar-agr.ics',
            content: icsContent,
          },
        ],
      }),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });

    if (!response.ok) {
      const details = await response.text();
      console.error(
        'inscricoes: falha no envio do e-mail de confirmação',
        response.status,
        details.slice(0, 300),
      );
      return { enviado: false, id: null };
    }

    const data = await response.json().catch(() => null);
    if (data && typeof data.id === 'string' && data.id.trim() !== '') {
      return { enviado: true, id: data.id.trim() };
    }

    console.error('inscricoes: resposta inesperada do Resend', JSON.stringify(data).slice(0, 200));
    return { enviado: false, id: null };
  } catch (error) {
    console.error(
      'inscricoes: erro ao enviar o e-mail de confirmação',
      error instanceof Error ? error.message : String(error),
    );
    return { enviado: false, id: null };
  }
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

Deno.serve(async (request: Request): Promise<Response> => {
  const originHeader = request.headers.get('origin');
  const origin = originHeader ? originHeader.replace(/\/+$/, '') : null;
  const originAllowed = !!origin && allowedOrigins().includes(origin);
  const corsOrigin = originAllowed ? origin : null;

  if (request.method === 'OPTIONS') {
    if (!originAllowed) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: corsHeaders(origin as string) });
  }

  if (request.method === 'GET') {
    return jsonResponse(
      { ok: true, service: 'webinar-myfly-inscricoes', message: 'Endpoint ativo.' },
      200,
      corsOrigin,
    );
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
    if (Object.keys(errors).length === 0) {
      const email = cleanText(body.email).toLowerCase();
      if (!(await emailDomainAcceptsMail(email))) {
        errors.email = EMAIL_DOMAIN_ERROR_MESSAGE;
      }
    }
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

    const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
    if (!supabaseUrl) throw new Error('SUPABASE_URL ausente no ambiente da função.');

    const rpcResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/registrar_inscricao`, {
      method: 'POST',
      headers: {
        'apikey': serviceKey(),
        'Authorization': `Bearer ${serviceKey()}`,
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
        p_origem: 'site',
        p_origem_lead: normalizeOrigemLead(body.origemLead),
        p_origem_informada: normalizeOrigemInformada(body.origemInformada),
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!rpcResponse.ok) {
      const details = await rpcResponse.text();
      console.error('inscricoes: falha no RPC registrar_inscricao', rpcResponse.status, details.slice(0, 300));
      return jsonResponse(
        { ok: false, code: 'SERVER_ERROR', message: GENERIC_ERROR_MESSAGE },
        500,
        corsOrigin,
      );
    }

    const result = await rpcResponse.json();
    if (result && result.ok === true && typeof result.id === 'string' && result.id.trim() !== '') {
      let emailEnviado = false;
      if (result.code === 'CREATED') {
        const envio = await enviarEmailConfirmacao({
          nome: cleanText(body.nome),
          email: cleanText(body.email).toLowerCase(),
          submissionId,
          supabaseUrl,
        });
        emailEnviado = envio.enviado;
        if (envio.enviado && envio.id) {
          await registrarStatusEmail({
            supabaseUrl,
            inscricaoId: result.id,
            emailId: envio.id,
            status: 'enviado',
          });
        } else if (!envio.enviado) {
          await registrarStatusEmail({
            supabaseUrl,
            inscricaoId: result.id,
            status: 'falhou',
          });
        }
      }
      return jsonResponse({ ...result, emailEnviado }, 200, corsOrigin);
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

    console.error('inscricoes: resposta inesperada do RPC', JSON.stringify(result).slice(0, 300));
    return jsonResponse(
      { ok: false, code: 'INVALID_RESPONSE', message: GENERIC_ERROR_MESSAGE },
      502,
      corsOrigin,
    );
  } catch (error) {
    console.error('inscricoes: erro interno', error instanceof Error ? error.message : String(error));
    return jsonResponse(
      { ok: false, code: 'SERVER_ERROR', message: GENERIC_ERROR_MESSAGE },
      500,
      corsOrigin,
    );
  }
});
