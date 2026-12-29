'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');
const {
  EVENTO_PADRAO,
  MENSAGENS,
  validateRegistration,
  mapRpcResult,
} = require('./lib/validation');
const AGREvento = require('../event-date.js');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const ASSETS_DIR = path.resolve(ROOT, '..', 'assets');
const VENDOR_DIR = path.join(ROOT, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd');
const ENV_FILE = path.join(ROOT, '.env');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const content = fs.readFileSync(file, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(ENV_FILE);

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 5600);
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const EVENTO = process.env.EVENTO || EVENTO_PADRAO;
const TABLE = 'inscricoes';
const TABLE_CONFIG = 'evento_config';
const PAGE_SIZE = 1000;
const MAX_BODY_BYTES = 20000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const ALLOWED_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Configuração ausente: preencha SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY em mini-app/.env.');
  process.exit(1);
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error('PORT inválida em mini-app/.env. Use um número entre 1 e 65535.');
  process.exit(1);
}

if (!LOOPBACK_HOSTS.has(HOST)) {
  console.error('Por segurança, o painel local só pode ser vinculado a endereços de loopback (127.0.0.1).');
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  realtime: { params: { eventsPerSecond: 10 } },
});

/* ---------------------------------------------------------
   Estado em memória e tempo real
   --------------------------------------------------------- */

/** @type {Map<string, object>} */
const registros = new Map();
/** @type {Set<import('node:http').ServerResponse>} */
const sseClients = new Set();

let realtimeStatus = 'connecting'; // connecting | online | reconnecting | offline
let lastSyncAt = null;
let syncing = false;
let syncPromise = null;
let pendingChanges = [];
let channel = null;
let fallbackTimer = null;
let eventoConfig = {
  data: AGREvento.DEFAULT_EVENTO.data,
  hora: AGREvento.DEFAULT_EVENTO.hora,
};
let eventoAtualizadoEm = null;

function normalizeInscricaoId(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return UUID_REGEX.test(raw) ? raw : null;
}

function normalizeEventoConfig(input) {
  const normalized = AGREvento.normalizeEvento(input);
  if (!normalized) return null;
  return { data: normalized.data, hora: normalized.hora };
}

function publicEventoConfig() {
  return {
    data: eventoConfig.data,
    hora: eventoConfig.hora,
    atualizadoEm: eventoAtualizadoEm,
  };
}

function applyEventoConfigFromRow(row, options = {}) {
  if (!row || (row.evento && row.evento !== EVENTO)) return false;
  const normalized = normalizeEventoConfig({ data: row.data, hora: row.hora });
  if (!normalized) return false;
  const changed = normalized.data !== eventoConfig.data || normalized.hora !== eventoConfig.hora;
  eventoConfig = normalized;
  eventoAtualizadoEm = row.atualizado_em || new Date().toISOString();
  if (changed && options.broadcast) {
    broadcast('evento', publicEventoConfig());
  }
  return changed;
}

async function loadEventoConfig(options = {}) {
  try {
    const { data, error } = await db
      .from(TABLE_CONFIG)
      .select('evento,data,hora,atualizado_em')
      .eq('evento', EVENTO)
      .limit(1);
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (row) applyEventoConfigFromRow(row, { broadcast: !!options.broadcast });
  } catch (error) {
    console.error('Falha ao carregar a data do evento:', error.message || error);
  }
  return publicEventoConfig();
}

async function saveEventoConfig(input) {
  const normalized = normalizeEventoConfig(input);
  if (!normalized) return null;
  const now = new Date().toISOString();
  const { data, error } = await db
    .from(TABLE_CONFIG)
    .upsert(
      {
        evento: EVENTO,
        data: normalized.data,
        hora: normalized.hora,
        atualizado_em: now,
      },
      { onConflict: 'evento' },
    )
    .select('evento,data,hora,atualizado_em');
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) || {
    evento: EVENTO,
    data: normalized.data,
    hora: normalized.hora,
    atualizado_em: now,
  };
  applyEventoConfigFromRow(row, { broadcast: false });
  eventoAtualizadoEm = row.atualizado_em || now;
  broadcast('evento', publicEventoConfig());
  return publicEventoConfig();
}

function sortRows(rows) {
  return rows.sort((a, b) => {
    const diff = new Date(b.criado_em).getTime() - new Date(a.criado_em).getTime();
    if (diff !== 0) return diff;
    return String(b.id).localeCompare(String(a.id));
  });
}

function listarRegistros() {
  return sortRows(Array.from(registros.values()));
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data) {
  for (const client of sseClients) {
    try {
      sendSse(client, event, data);
    } catch (_error) {
      sseClients.delete(client);
    }
  }
}

function setRealtimeStatus(status) {
  if (realtimeStatus === status) return;
  realtimeStatus = status;
  broadcast('status', { status: realtimeStatus, atualizadoEm: lastSyncAt });
}

function applyChangeToMap(tipo, row) {
  if (!row || typeof row !== 'object') return null;

  if (tipo === 'DELETE') {
    const id = row.id;
    if (!id || !registros.has(id)) return null;
    if (row.evento && row.evento !== EVENTO) return null;
    registros.delete(id);
    return { tipo: 'DELETE', id };
  }

  if (!row.id || row.evento !== EVENTO) return null;
  registros.set(row.id, row);
  return { tipo: tipo === 'UPDATE' ? 'UPDATE' : 'INSERT', registro: row };
}

function handleRealtimeChange(tipo, row) {
  if (syncing) {
    pendingChanges.push({ tipo, row });
    return;
  }
  const change = applyChangeToMap(tipo, row);
  if (!change) return;
  lastSyncAt = new Date().toISOString();
  broadcast('change', change);
}

async function fetchAllRows() {
  const rows = [];
  let from = 0;

  for (;;) {
    const { data, error } = await db
      .from(TABLE)
      .select('id,submission_id,criado_em,nome,email,empresa,segmento,cargo,whatsapp,consentimento_lgpd,origem,origem_lead,origem_informada,evento,email_provedor_id,email_status,email_status_atualizado_em')
      .eq('evento', EVENTO)
      .order('criado_em', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return rows;
}

async function synchronize(reason = 'manual') {
  if (syncPromise) return syncPromise;

  syncing = true;
  pendingChanges = [];

  syncPromise = (async () => {
    try {
      const rows = await fetchAllRows();
      registros.clear();
      for (const row of rows) registros.set(row.id, row);

      // Aplica eventos que chegaram enquanto a leitura estava em andamento.
      for (const change of pendingChanges) applyChangeToMap(change.tipo, change.row);
      pendingChanges = [];

      lastSyncAt = new Date().toISOString();
      if (reason === 'subscribed') setRealtimeStatus('online');
      else if (realtimeStatus === 'offline') realtimeStatus = 'reconnecting';

      broadcast('snapshot', {
        registros: listarRegistros(),
        status: realtimeStatus,
        atualizadoEm: lastSyncAt,
      });

      if (reason !== 'subscribed') {
        broadcast('status', { status: realtimeStatus, atualizadoEm: lastSyncAt });
      }
    } catch (error) {
      pendingChanges = [];
      console.error('Falha ao carregar inscrições do Supabase:', error.message || error);
      if (reason === 'subscribed') realtimeStatus = 'reconnecting';
      else if (!lastSyncAt) realtimeStatus = 'offline';
      broadcast('status', { status: realtimeStatus, atualizadoEm: lastSyncAt });
      throw error;
    } finally {
      syncing = false;
      syncPromise = null;
    }
  })();

  return syncPromise;
}

function scheduleFallbackResync() {
  if (fallbackTimer) clearInterval(fallbackTimer);
  fallbackTimer = setInterval(() => {
    // Enquanto o Realtime não estiver online, busca o snapshot periodicamente.
    if (realtimeStatus !== 'online') {
      synchronize('fallback').catch(() => {});
    }
  }, 10000);
  if (typeof fallbackTimer.unref === 'function') fallbackTimer.unref();
}

function startRealtime() {
  if (channel) return;

  channel = db
    .channel('painel-inscricoes-tempo-real')
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: TABLE },
      (payload) => handleRealtimeChange('INSERT', payload.new),
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: TABLE },
      (payload) => handleRealtimeChange('UPDATE', payload.new),
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: TABLE },
      (payload) => handleRealtimeChange('DELETE', payload.old),
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: TABLE_CONFIG },
      (payload) => {
        if (payload && payload.new) {
          applyEventoConfigFromRow(payload.new, { broadcast: true });
        }
      },
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        synchronize('subscribed').catch(() => {});
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        setRealtimeStatus('reconnecting');
      }
    });
}

async function stopRealtime() {
  if (fallbackTimer) clearInterval(fallbackTimer);
  if (channel) {
    const current = channel;
    channel = null;
    try {
      await db.removeChannel(current);
    } catch (_error) {
      // encerramento local: ignora falha de desconexão
    }
  }
}

/* ---------------------------------------------------------
   HTTP
   --------------------------------------------------------- */

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

/**
 * Aceita apenas requisições destinadas ao próprio painel local:
 * - Host precisa ser de loopback (evita DNS rebinding);
 * - se houver Origin, precisa ser do mesmo painel local (evita CSRF entre sites).
 */
function isTrustedLocalRequest(req) {
  const hostHeader = String(req.headers.host || '').trim().toLowerCase();
  let hostUrl;
  try {
    hostUrl = new URL(`http://${hostHeader}`);
  } catch (_error) {
    return false;
  }
  if (!ALLOWED_HOSTNAMES.has(hostUrl.hostname) || hostUrl.port !== String(PORT)) return false;

  const originHeader = req.headers.origin;
  if (!originHeader) return true;

  let originUrl;
  try {
    originUrl = new URL(String(originHeader));
  } catch (_error) {
    return false;
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false;
  if (!ALLOWED_HOSTNAMES.has(originUrl.hostname) || originUrl.port !== String(PORT)) return false;

  return originUrl.hostname === hostUrl.hostname;
}

function sendJson(res, status, body) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;

    function fail(error) {
      if (done) return;
      done = true;
      reject(error);
    }

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        fail(Object.assign(new Error('payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : null);
      } catch (_error) {
        reject(Object.assign(new Error('invalid json'), { status: 400 }));
      }
    });
    req.on('error', (error) => fail(error));
  });
}

async function handleCreate(req, res) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    sendJson(res, 415, { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', message: MENSAGENS.bodyInvalido });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const status = error.status === 413 ? 413 : 400;
    const message = status === 413 ? MENSAGENS.generica : MENSAGENS.bodyInvalido;
    sendJson(res, status, { ok: false, code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST', message });
    return;
  }

  const validacao = validateRegistration(body);
  if (!validacao.ok) {
    sendJson(res, validacao.status, validacao.body);
    return;
  }

  const { data } = validacao;

  try {
    const { data: rpc, error } = await db.rpc('registrar_inscricao', {
      p_submission_id: data.submissionId,
      p_nome: data.nome,
      p_email: data.email,
      p_empresa: data.empresa,
      p_segmento: data.segmento,
      p_cargo: data.cargo,
      p_whatsapp: data.whatsapp,
      p_consentimento: data.consentimento,
      p_origem: 'mini_app',
      p_origem_lead: data.origemLead || null,
      p_origem_informada: data.origemInformada || null,
    });

    if (error) {
      console.error('Falha no RPC registrar_inscricao (mini app):', error.message || error);
      sendJson(res, 500, { ok: false, code: 'SERVER_ERROR', message: MENSAGENS.generica });
      return;
    }

    const mapped = mapRpcResult(rpc);
    sendJson(res, mapped.status, mapped.body);
  } catch (error) {
    console.error('Erro ao registrar inscrição pelo mini app:', error.message || error);
    sendJson(res, 500, { ok: false, code: 'SERVER_ERROR', message: MENSAGENS.generica });
  }
}

async function handleDelete(req, res, rawId) {
  const id = normalizeInscricaoId(rawId);
  if (!id) {
    sendJson(res, 400, {
      ok: false,
      code: 'BAD_REQUEST',
      message: 'Identificador de inscrição inválido.',
    });
    return;
  }

  try {
    const { data, error } = await db
      .from(TABLE)
      .delete()
      .eq('id', id)
      .eq('evento', EVENTO)
      .select('id');

    if (error) {
      console.error('Falha ao excluir inscrição no Supabase:', error.message || error);
      sendJson(res, 500, {
        ok: false,
        code: 'SERVER_ERROR',
        message: 'Não foi possível excluir a inscrição agora. Tente novamente.',
      });
      return;
    }

    const deleted = Array.isArray(data) ? data : data ? [data] : [];
    if (!deleted.length) {
      sendJson(res, 404, {
        ok: false,
        code: 'NOT_FOUND',
        message: 'Inscrição não encontrada ou já excluída.',
      });
      return;
    }

    const change = applyChangeToMap('DELETE', { id, evento: EVENTO });
    if (change) {
      lastSyncAt = new Date().toISOString();
      broadcast('change', change);
    }

    sendJson(res, 200, { ok: true, code: 'DELETED', id });
  } catch (error) {
    console.error('Erro ao excluir inscrição pelo mini app:', error.message || error);
    sendJson(res, 500, {
      ok: false,
      code: 'SERVER_ERROR',
      message: 'Não foi possível excluir a inscrição agora. Tente novamente.',
    });
  }
}

async function handleEventoUpdate(req, res) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    sendJson(res, 415, { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', message: MENSAGENS.bodyInvalido });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const status = error.status === 413 ? 413 : 400;
    const message = status === 413 ? MENSAGENS.generica : MENSAGENS.bodyInvalido;
    sendJson(res, status, { ok: false, code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST', message });
    return;
  }

  const normalized = normalizeEventoConfig(body);
  if (!normalized) {
    sendJson(res, 400, {
      ok: false,
      code: 'BAD_REQUEST',
      message: 'Informe uma data e um horário válidos para o evento.',
    });
    return;
  }

  try {
    const saved = await saveEventoConfig(normalized);
    sendJson(res, 200, { ok: true, code: 'EVENTO_UPDATED', evento: saved });
  } catch (error) {
    console.error('Erro ao salvar a data do evento pelo mini app:', error.message || error);
    sendJson(res, 500, {
      ok: false,
      code: 'SERVER_ERROR',
      message: 'Não foi possível salvar a data do evento agora. Tente novamente.',
    });
  }
}

function handleApi(req, res, pathname) {
  if (pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': conectado\n\n');
    sseClients.add(res);

    sendSse(res, 'snapshot', {
      registros: listarRegistros(),
      status: realtimeStatus,
      atualizadoEm: lastSyncAt,
      evento: publicEventoConfig(),
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch (_error) {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 15000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
    return;
  }

  if (pathname === '/api/inscricoes' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      registros: listarRegistros(),
      status: realtimeStatus,
      atualizadoEm: lastSyncAt,
      evento: publicEventoConfig(),
    });
    return;
  }

  if (pathname === '/api/evento' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, evento: publicEventoConfig() });
    return;
  }

  if (pathname === '/api/evento' && req.method === 'PUT') {
    handleEventoUpdate(req, res);
    return;
  }

  if (pathname === '/api/inscricoes' && req.method === 'POST') {
    handleCreate(req, res);
    return;
  }

  const deleteMatch = pathname.match(/^\/api\/inscricoes\/([^/]+)$/);
  if (deleteMatch && req.method === 'DELETE') {
    let idParam;
    try {
      idParam = decodeURIComponent(deleteMatch[1]);
    } catch (_error) {
      idParam = '';
    }
    handleDelete(req, res, idParam);
    return;
  }

  if (pathname === '/api/sync' && req.method === 'POST') {
    Promise.all([synchronize('manual'), loadEventoConfig({ broadcast: true })])
      .then(() =>
        sendJson(res, 200, {
          ok: true,
          status: realtimeStatus,
          atualizadoEm: lastSyncAt,
          evento: publicEventoConfig(),
        }),
      )
      .catch(() => sendJson(res, 502, { ok: false, message: 'Não foi possível atualizar agora.' }));
    return;
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      realtime: realtimeStatus,
      atualizadoEm: lastSyncAt,
      total: registros.size,
      evento: publicEventoConfig(),
    });
    return;
  }

  sendJson(res, 404, { ok: false, message: 'Rota não encontrada.' });
}

function resolveStaticFile(pathname) {
  if (pathname === '/' || pathname === '') return path.join(PUBLIC_DIR, 'index.html');

  let baseDir = PUBLIC_DIR;
  let relative = pathname;

  if (pathname.startsWith('/assets/')) {
    baseDir = ASSETS_DIR;
    relative = pathname.slice('/assets/'.length);
  } else if (pathname.startsWith('/vendor/')) {
    baseDir = VENDOR_DIR;
    relative = pathname.slice('/vendor/'.length);
  } else {
    relative = pathname.replace(/^\/+/, '');
  }

  let decoded;
  try {
    decoded = decodeURIComponent(relative);
  } catch (_error) {
    return null;
  }

  if (!decoded || decoded.includes('\0')) return null;
  const filePath = path.resolve(baseDir, decoded);
  const allowedRoot = baseDir + path.sep;
  if (!filePath.startsWith(allowedRoot)) return null;
  return filePath;
}

async function handleStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Método não permitido.');
    return;
  }

  const filePath = resolveStaticFile(pathname);
  if (!filePath) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Arquivo não encontrado.');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (_error) {
    stat = null;
  }

  if (!stat || !stat.isFile()) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Arquivo não encontrado.');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const isAppShell = ext === '.html' || ext === '.css' || ext === '.js';
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': isAppShell ? 'no-store' : 'public, max-age=3600',
  };

  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  fs.createReadStream(filePath)
    .on('error', () => {
      if (!res.writableEnded) res.end();
    })
    .pipe(res);
}

const server = http.createServer((req, res) => {
  if (!isTrustedLocalRequest(req)) {
    sendJson(res, 403, { ok: false, code: 'FORBIDDEN', message: 'Acesso permitido apenas pelo próprio painel local.' });
    return;
  }

  let url;
  try {
    url = new URL(req.url, `http://${HOST}:${PORT}`);
  } catch (_error) {
    res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Requisição inválida.');
    return;
  }

  const pathname = url.pathname;
  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname);
    return;
  }

  handleStatic(req, res, pathname).catch((error) => {
    console.error('Erro ao servir arquivo estático:', error.message || error);
    if (!res.headersSent) {
      res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (!res.writableEnded) res.end('Erro interno.');
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`A porta ${PORT} já está em uso. Encerre o outro processo ou defina PORT no mini-app/.env.`);
  } else {
    console.error('Erro no servidor local:', error.message || error);
  }
  process.exit(1);
});

async function start() {
  await Promise.allSettled([synchronize('startup'), loadEventoConfig()]);

  server.listen(PORT, HOST, () => {
    console.log(`Painel local do Webinar AGR: http://${HOST}:${PORT}`);
    console.log('Tempo real: conectando ao Supabase...');
  });

  startRealtime();
  scheduleFallbackResync();
}

function shutdown() {
  server.close(() => {
    stopRealtime().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (require.main === module) {
  start();
}

module.exports = {
  server,
  loadEnvFile,
  resolveStaticFile,
  listarRegistros,
  isTrustedLocalRequest,
  normalizeInscricaoId,
  normalizeEventoConfig,
  publicEventoConfig,
};
