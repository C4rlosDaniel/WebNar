const encoder = new TextEncoder();

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function verifySvix(payload: string, headers: Headers, secret: string): Promise<boolean> {
  const msgId = headers.get('svix-id');
  const msgTimestamp = headers.get('svix-timestamp');
  const msgSignature = headers.get('svix-signature');
  if (!msgId || !msgTimestamp || !msgSignature) return false;

  const now = Math.floor(Date.now() / 1000);
  const ts = Number(msgTimestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 300) return false;

  const secretBytes = base64ToBytes(secret.startsWith('whsec_') ? secret.slice(6) : secret);
  const key = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signed = await crypto.subtle.sign('HMAC', key, encoder.encode(`${msgId}.${msgTimestamp}.${payload}`));
  const expected = bytesToBase64(new Uint8Array(signed));

  return msgSignature.split(' ').some((part) => {
    const [version, sig] = part.split(',');
    return version === 'v1' && typeof sig === 'string' && timingSafeEqual(sig, expected);
  });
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
    } catch (_error) { /* ignore */ }
  }
  throw new Error('Chave de serviço do Supabase não configurada.');
}

function mapStatus(type: string): string | null {
  switch (type) {
    case 'email.delivered': return 'entregue';
    case 'email.bounced': return 'bounce';
    case 'email.complained': return 'reclamado';
    case 'email.delivery_delayed': return 'atrasado';
    case 'email.sent': return 'enviado';
    default: return null;
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return json({ ok: false, message: 'Method not allowed' }, 405);
  }

  const webhookSecret = (Deno.env.get('RESEND_WEBHOOK_SECRET') || '').trim();
  if (!webhookSecret) {
    console.error('resend-webhook: RESEND_WEBHOOK_SECRET ausente.');
    return json({ ok: false, message: 'Webhook não configurado.' }, 500);
  }

  const rawBody = await req.text();
  let valid = false;
  try {
    valid = await verifySvix(rawBody, req.headers, webhookSecret);
  } catch (error) {
    console.error('resend-webhook: erro ao validar assinatura', error instanceof Error ? error.message : String(error));
    return json({ ok: false, message: 'Assinatura inválida.' }, 400);
  }
  if (!valid) {
    return json({ ok: false, message: 'Assinatura inválida.' }, 400);
  }

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, message: 'JSON inválido.' }, 400);
  }

  const type = typeof event.type === 'string' ? event.type : '';
  const status = mapStatus(type);
  if (!status) {
    return json({ ok: true, ignored: true, type }, 200);
  }

  const data = (event.data && typeof event.data === 'object') ? (event.data as Record<string, unknown>) : {};
  const emailId = typeof data.email_id === 'string' ? data.email_id
    : typeof data.id === 'string' ? data.id
    : null;
  if (!emailId) {
    console.warn('resend-webhook: evento sem email_id', type);
    return json({ ok: true, ignored: true, reason: 'missing_email_id' }, 200);
  }

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
  if (!supabaseUrl) {
    console.error('resend-webhook: SUPABASE_URL ausente.');
    return json({ ok: false, message: 'Configuração ausente.' }, 500);
  }

  const occurredAt = typeof event.created_at === 'string' ? event.created_at : new Date().toISOString();
  const response = await fetch(
    `${supabaseUrl}/rest/v1/inscricoes?email_provedor_id=eq.${encodeURIComponent(emailId)}`,
    {
      method: 'PATCH',
      headers: {
        'apikey': serviceKey(),
        'Authorization': `Bearer ${serviceKey()}`,
        'Content-Type': 'application/json',
        'Prefer': 'return=representation',
      },
      body: JSON.stringify({
        email_status: status,
        email_status_atualizado_em: occurredAt,
      }),
    },
  );

  if (!response.ok) {
    const details = await response.text();
    console.error('resend-webhook: falha ao atualizar status', response.status, details.slice(0, 300));
    return json({ ok: false, message: 'Falha ao atualizar.' }, 500);
  }

  const rows = await response.json().catch(() => []);
  const updated = Array.isArray(rows) ? rows.length : 0;
  return json({ ok: true, status, emailId, updated }, 200);
});
