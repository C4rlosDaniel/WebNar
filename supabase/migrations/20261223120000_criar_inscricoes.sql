-- Webinar MyFly — armazenamento das inscrições
-- Fonte de verdade: Supabase (PostgreSQL).
-- O acesso público acontece somente pela Edge Function "inscricoes", que chama
-- a função registrar_inscricao com a chave de serviço (server-side).

create table public.inscricoes (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique,
  criado_em timestamptz not null default now(),
  nome text not null check (char_length(nome) between 2 and 120),
  email text not null check (char_length(email) between 3 and 254 and email = lower(btrim(email))),
  empresa text not null check (char_length(empresa) between 2 and 120),
  segmento text not null check (segmento in ('Varejo', 'Contabilidade', 'Comércio', 'Outro')),
  cargo text not null check (char_length(cargo) between 2 and 100),
  whatsapp text null check (whatsapp is null or whatsapp ~ '^[0-9]{10,11}$'),
  consentimento_lgpd boolean not null check (consentimento_lgpd),
  origem text not null check (origem in ('site', 'mini_app')),
  evento text not null default 'webinar-myfly-2026-12-25'
);

comment on table public.inscricoes is
  'Inscrições do Webinar MyFly (25/12/2026). Acesso somente pelo backend com chave de serviço.';

create unique index inscricoes_email_unique
  on public.inscricoes (lower(email));

create index inscricoes_criado_em_idx
  on public.inscricoes (criado_em desc);

create index inscricoes_origem_idx
  on public.inscricoes (origem);

create index inscricoes_segmento_idx
  on public.inscricoes (segmento);

-- RLS: nenhuma política pública. Leituras e gravações passam pelo backend.
alter table public.inscricoes enable row level security;

revoke all on table public.inscricoes from public, anon, authenticated;
grant select, insert, update, delete on table public.inscricoes to service_role;

-- Realtime para o painel local. REPLICA IDENTITY FULL também informa a linha
-- antiga em exclusões administrativas.
alter table public.inscricoes replica identity full;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'inscricoes'
  ) then
    alter publication supabase_realtime add table public.inscricoes;
  end if;
end
$$;

-- Gravação idempotente e validação autoritativa no banco.
create or replace function public.registrar_inscricao(
  p_submission_id uuid,
  p_nome text,
  p_email text,
  p_empresa text,
  p_segmento text,
  p_cargo text,
  p_whatsapp text,
  p_consentimento boolean,
  p_origem text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_nome text := btrim(regexp_replace(regexp_replace(coalesce(p_nome, ''), '[[:cntrl:]]+', ' ', 'g'), '[[:space:]]+', ' ', 'g'));
  v_email text := lower(btrim(regexp_replace(coalesce(p_email, ''), '[[:space:]]+', '', 'g')));
  v_empresa text := btrim(regexp_replace(regexp_replace(coalesce(p_empresa, ''), '[[:cntrl:]]+', ' ', 'g'), '[[:space:]]+', ' ', 'g'));
  v_segmento text := btrim(coalesce(p_segmento, ''));
  v_cargo text := btrim(regexp_replace(regexp_replace(coalesce(p_cargo, ''), '[[:cntrl:]]+', ' ', 'g'), '[[:space:]]+', ' ', 'g'));
  v_whatsapp text := btrim(regexp_replace(regexp_replace(coalesce(p_whatsapp, ''), '[[:cntrl:]]+', ' ', 'g'), '[[:space:]]+', ' ', 'g'));
  v_digits text;
  v_errors jsonb := '{}'::jsonb;
  v_id uuid;
  v_existing_id uuid;
begin
  if p_submission_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'BAD_REQUEST',
      'message', 'Não foi possível identificar o envio. Recarregue a página e tente novamente.'
    );
  end if;

  if char_length(v_nome) < 2 then
    v_errors := v_errors || jsonb_build_object('nome', 'Informe seu nome completo.');
  elsif char_length(v_nome) > 120 then
    v_errors := v_errors || jsonb_build_object('nome', 'Informe um nome com no máximo 120 caracteres.');
  end if;

  if v_email = '' then
    v_errors := v_errors || jsonb_build_object('email', 'Informe seu e-mail.');
  elsif char_length(v_email) > 254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]{2,}$' then
    v_errors := v_errors || jsonb_build_object('email', 'Digite um e-mail válido, como nome@empresa.com.br.');
  end if;

  if char_length(v_empresa) < 2 then
    v_errors := v_errors || jsonb_build_object('empresa', 'Informe o nome da sua empresa.');
  elsif char_length(v_empresa) > 120 then
    v_errors := v_errors || jsonb_build_object('empresa', 'Informe um nome de empresa com no máximo 120 caracteres.');
  end if;

  if v_segmento not in ('Varejo', 'Contabilidade', 'Comércio', 'Outro') then
    v_errors := v_errors || jsonb_build_object('segmento', 'Selecione o segmento da sua empresa.');
  end if;

  if char_length(v_cargo) < 2 then
    v_errors := v_errors || jsonb_build_object('cargo', 'Informe seu cargo.');
  elsif char_length(v_cargo) > 100 then
    v_errors := v_errors || jsonb_build_object('cargo', 'Informe um cargo com no máximo 100 caracteres.');
  end if;

  if v_whatsapp <> '' then
    if char_length(v_whatsapp) > 30 then
      v_errors := v_errors || jsonb_build_object('whatsapp', 'Digite um WhatsApp válido com DDD.');
    else
      v_digits := regexp_replace(v_whatsapp, '[^0-9]', '', 'g');
      if (char_length(v_digits) in (12, 13)) and left(v_digits, 2) = '55' then
        v_digits := substring(v_digits from 3);
      end if;
      if char_length(v_digits) not in (10, 11)
         or substring(v_digits from 1 for 2)::integer not between 11 and 99 then
        v_errors := v_errors || jsonb_build_object('whatsapp', 'Digite um WhatsApp válido com DDD, por exemplo (11) 91234-5678.');
      else
        v_whatsapp := v_digits;
      end if;
    end if;
  else
    v_whatsapp := null;
  end if;

  if p_consentimento is distinct from true then
    v_errors := v_errors || jsonb_build_object('consentimento', 'É necessário aceitar a Política de Privacidade para continuar.');
  end if;

  if p_origem is null or p_origem not in ('site', 'mini_app') then
    return jsonb_build_object(
      'ok', false,
      'code', 'BAD_REQUEST',
      'message', 'Origem da inscrição inválida.'
    );
  end if;

  if v_errors <> '{}'::jsonb then
    return jsonb_build_object(
      'ok', false,
      'code', 'VALIDATION',
      'message', 'Revise os campos destacados e tente novamente.',
      'fields', v_errors
    );
  end if;

  -- Reenvio do mesmo envio (ex.: perda de resposta após gravar).
  select id into v_existing_id
  from public.inscricoes
  where submission_id = p_submission_id;

  if v_existing_id is not null then
    return jsonb_build_object(
      'ok', true,
      'code', 'ALREADY_RECORDED',
      'message', 'Inscrição já registrada.',
      'id', v_existing_id
    );
  end if;

  insert into public.inscricoes (
    submission_id,
    nome,
    email,
    empresa,
    segmento,
    cargo,
    whatsapp,
    consentimento_lgpd,
    origem
  ) values (
    p_submission_id,
    v_nome,
    v_email,
    v_empresa,
    v_segmento,
    v_cargo,
    v_whatsapp,
    true,
    p_origem
  )
  on conflict do nothing
  returning id into v_id;

  if v_id is not null then
    return jsonb_build_object(
      'ok', true,
      'code', 'CREATED',
      'message', 'Inscrição registrada com sucesso.',
      'id', v_id
    );
  end if;

  -- Conflito: o mesmo envio chegou em paralelo ou o e-mail já existe.
  select id into v_existing_id
  from public.inscricoes
  where submission_id = p_submission_id;

  if v_existing_id is not null then
    return jsonb_build_object(
      'ok', true,
      'code', 'ALREADY_RECORDED',
      'message', 'Inscrição já registrada.',
      'id', v_existing_id
    );
  end if;

  return jsonb_build_object(
    'ok', false,
    'code', 'DUPLICATE',
    'message', 'Este e-mail já está inscrito no webinar.'
  );
end;
$$;

comment on function public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text) is
  'Registra uma inscrição do Webinar MyFly com validação, idempotência e bloqueio de e-mail duplicado.';

revoke all on function public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text)
  to service_role;

-- Atualiza o cache do PostgREST para a função recém-criada.
notify pgrst, 'reload schema';
