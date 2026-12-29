'use strict';

/**
 * Gera hosted-dist/ com o painel estático para publicação na Vercel
 * (painel.seudominio.com). O acesso é protegido por Supabase Auth + RLS.
 *
 * A chave publishable é pública e pode ir para o navegador. NUNCA use aqui
 * a chave service_role/secret. Em produção, configure opcionalmente:
 *   PAINEL_SUPABASE_URL
 *   PAINEL_SUPABASE_PUBLISHABLE_KEY
 *   PAINEL_FUNCTION_NAME (padrão: painel-inscricoes)
 *   PAINEL_FORM_URL (URL pública da landing page com o formulário)
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const OUT_DIR = path.join(ROOT, 'hosted-dist');
const SUPABASE_UMD = path.join(
  ROOT,
  'node_modules',
  '@supabase',
  'supabase-js',
  'dist',
  'umd',
  'supabase.js',
);

const DEFAULT_SUPABASE_URL = 'https://yudokjlfsgodovcmxexo.supabase.co';
const DEFAULT_PUBLISHABLE_KEY = 'sb_publishable_eCVGiltHlmG7ohOxeKwHLg_fnPvNXgj';
const DEFAULT_FUNCTION_NAME = 'painel-inscricoes';
const DEFAULT_EVENTO = 'webinar-myfly-2026-12-25';

function fail(message) {
  throw new Error(message);
}

function build() {
  const supabaseUrl = String(
    process.env.PAINEL_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      DEFAULT_SUPABASE_URL,
  )
    .trim()
    .replace(/\/+$/, '');
  const publishableKey = String(
    process.env.PAINEL_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      DEFAULT_PUBLISHABLE_KEY,
  ).trim();
  const functionName = String(process.env.PAINEL_FUNCTION_NAME || DEFAULT_FUNCTION_NAME)
    .trim()
    .replace(/^\/+/, '');
  const evento = String(process.env.PAINEL_EVENTO || DEFAULT_EVENTO).trim();
  const formUrl = String(process.env.PAINEL_FORM_URL || '').trim();

  if (!/^https:\/\/[^\s/]+/.test(supabaseUrl)) {
    fail('PAINEL_SUPABASE_URL precisa ser uma URL HTTPS do Supabase.');
  }
  if (!publishableKey) {
    fail('PAINEL_SUPABASE_PUBLISHABLE_KEY está vazia.');
  }
  if (/^sb_secret_/i.test(publishableKey)) {
    fail('Use a chave publishable no painel; a chave secret/service_role nunca vai ao navegador.');
  }
  if (publishableKey.split('.').length === 3) {
    try {
      const payload = JSON.parse(
        Buffer.from(publishableKey.split('.')[1], 'base64url').toString('utf8'),
      );
      if (payload && payload.role === 'service_role') {
        fail('A chave informada é service_role; use a chave publishable/anon.');
      }
    } catch (error) {
      if (error && /service_role/.test(String(error.message))) throw error;
    }
  }
  if (!functionName) fail('PAINEL_FUNCTION_NAME está vazio.');
  if (!evento) fail('PAINEL_EVENTO está vazio.');
  if (formUrl) {
    let parsedFormUrl = null;
    try {
      parsedFormUrl = new URL(formUrl);
    } catch (_error) {
      parsedFormUrl = null;
    }
    if (
      !parsedFormUrl ||
      (parsedFormUrl.protocol !== 'https:' && parsedFormUrl.protocol !== 'http:')
    ) {
      fail('PAINEL_FORM_URL precisa ser uma URL HTTP(S) completa da landing page.');
    }
  }

  if (!fs.existsSync(SUPABASE_UMD)) {
    fail('supabase.js (UMD) não encontrado. Rode npm install em mini-app/.');
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const file of ['index.html', 'styles.css', 'event-date.js', 'app.js', 'export-xlsx.js']) {
    const source = path.join(PUBLIC_DIR, file);
    if (!fs.existsSync(source)) fail(`Arquivo não encontrado: public/${file}`);
    fs.copyFileSync(source, path.join(OUT_DIR, file));
  }

  const logoSrc = path.join(PUBLIC_DIR, 'assets', 'logo-agr.webp');
  if (!fs.existsSync(logoSrc)) fail('Logo não encontrado: public/assets/logo-agr.webp');
  fs.mkdirSync(path.join(OUT_DIR, 'assets'), { recursive: true });
  fs.copyFileSync(logoSrc, path.join(OUT_DIR, 'assets', 'logo-agr.webp'));
  const faviconSrc = path.join(PUBLIC_DIR, 'assets', 'favicon.svg');
  if (!fs.existsSync(faviconSrc)) fail('Favicon não encontrado: public/assets/favicon.svg');
  fs.copyFileSync(faviconSrc, path.join(OUT_DIR, 'assets', 'favicon.svg'));

  fs.mkdirSync(path.join(OUT_DIR, 'vendor'), { recursive: true });
  fs.copyFileSync(SUPABASE_UMD, path.join(OUT_DIR, 'vendor', 'supabase.js'));

  const config = {
    mode: 'hosted',
    supabaseUrl,
    supabasePublishableKey: publishableKey,
    functionName,
    evento,
    formUrl,
  };
  const configJs = [
    '(function () {',
    "  'use strict';",
    '  window.MYFLY_PANEL_CONFIG = Object.freeze(' + JSON.stringify(config, null, 2) + ');',
    "  document.documentElement.classList.add('mode-hosted');",
    '})();',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(OUT_DIR, 'config.js'), configJs, 'utf8');

  if (!formUrl) {
    console.warn(
      'Aviso: PAINEL_FORM_URL não definido; a aba Formulário ficará sem link até o build com a URL pública da landing.',
    );
  }
  console.log('Painel publicado pronto em hosted-dist/ (modo hospedado, Supabase: ' + supabaseUrl + ').');
}

try {
  build();
} catch (error) {
  console.error('Falha ao preparar o painel para publicação:', error.message || error);
  process.exit(1);
}
