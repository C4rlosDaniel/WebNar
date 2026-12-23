'use strict';

/**
 * Cria (ou atualiza a senha de) um usuário do Supabase Auth e o autoriza
 * no painel de inscrições (public.painel_admins).
 *
 * Uso:
 *   npm run admin:create -- email@exemplo.com "senha-forte"
 *   ou defina ADMIN_PASSWORD no ambiente.
 *
 * Usa SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY de mini-app/.env.
 * Nunca imprima nem versione a chave de serviço.
 */

const fs = require('node:fs');
const path = require('node:path');

const ENV_FILE = path.join(__dirname, '..', '.env');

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

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_error) {
    return null;
  }
}

async function request(url, options) {
  const response = await fetch(url, options);
  const body = await readJson(response);
  return { response, body };
}

async function findUserByEmail(baseUrl, key, email) {
  for (let page = 1; page <= 20; page++) {
    const { response, body } = await request(
      `${baseUrl}/auth/v1/admin/users?page=${page}&per_page=1000`,
      {
        headers: {
          'apikey': key,
          'Authorization': `Bearer ${key}`,
          'Accept': 'application/json',
        },
      },
    );
    if (!response.ok) throw new Error(`Falha ao listar usuários (${response.status}).`);
    const users = body && Array.isArray(body.users) ? body.users : [];
    const found = users.find(
      (user) => String(user.email || '').toLowerCase() === email.toLowerCase(),
    );
    if (found) return found;
    if (users.length < 1000) break;
  }
  return null;
}

async function main() {
  loadEnvFile(ENV_FILE);

  const baseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!baseUrl || !key) {
    fail('Preencha SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY em mini-app/.env.');
  }

  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  const email = String(args[0] || '').trim().toLowerCase();
  const password = String(args[1] || process.env.ADMIN_PASSWORD || '');

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    fail('Uso: npm run admin:create -- email@exemplo.com "senha-forte"');
  }
  if (password.length < 8) {
    fail('A senha do administrador precisa ter pelo menos 8 caracteres.');
  }

  const authHeaders = {
    'apikey': key,
    'Authorization': `Bearer ${key}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };

  let user = null;
  const created = await request(`${baseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ email, password, email_confirm: true }),
  });

  if (created.response.ok && created.body && created.body.id) {
    user = created.body;
    console.log('Usuário criado no Supabase Auth.');
  } else {
    const existing = await findUserByEmail(baseUrl, key, email);
    if (!existing) {
      const detail = created.body && (created.body.msg || created.body.message || created.body.error_description);
      throw new Error(`Não foi possível criar o usuário: ${detail || created.response.status}`);
    }
    const updated = await request(`${baseUrl}/auth/v1/admin/users/${existing.id}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ password, email_confirm: true }),
    });
    if (!updated.response.ok) {
      throw new Error(`Não foi possível atualizar a senha do usuário (${updated.response.status}).`);
    }
    user = existing;
    console.log('Usuário já existia no Supabase Auth; senha atualizada.');
  }

  const link = await request(`${baseUrl}/rest/v1/painel_admins`, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'Prefer': 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ user_id: user.id }),
  });
  if (!link.response.ok) {
    const detail = link.body && (link.body.message || link.body.msg);
    throw new Error(`Falha ao autorizar usuário no painel (${link.response.status}): ${detail || ''}`);
  }

  console.log(`Administrador autorizado no painel: ${email}`);
}

main().catch((error) => {
  console.error('Falha ao criar administrador:', error.message || error);
  process.exit(1);
});
