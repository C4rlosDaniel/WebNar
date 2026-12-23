-- Webinar MyFly — origem informada pelo próprio inscrito no formulário
-- A landing page pergunta "Como você ficou sabendo do webinar?" e envia
-- origemInformada (uma das opções ou "Outro: detalhe"). O valor é opcional
-- no servidor para compatibilidade, sanitizado e limitado a 80 caracteres.

alter table public.inscricoes
  add column if not exists origem_informada text null;

alter table public.inscricoes
  drop constraint if exists inscricoes_origem_informada_tamanho;

alter table public.inscricoes
  add constraint inscricoes_origem_informada_tamanho
  check (origem_informada is null or char_length(origem_informada) between 1 and 80);

comment on column public.inscricoes.origem_informada is
  'Como o inscrito ficou sabendo do webinar (resposta dada no formulário).';

create index if not exists inscricoes_origem_informada_idx
  on public.inscricoes (origem_informada);

-- A assinatura ganha p_origem_informada. Remove versões anteriores para não
-- deixar sobrecargas antigas sem gravação do novo campo.
drop function if exists public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text);
drop function if exists public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text, text);

create or replace function public.registrar_inscricao(
  p_submission_id uuid,
  p_nome text,
  p_email text,
  p_empresa text,
  p_segmento text,
  p_cargo text,
  p_whatsapp text,
  p_consentimento boolean,
  p_origem text,
  p_origem_lead text default null,
  p_origem_informada text default null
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
  v_origem_lead text := nullif(
    left(
      btrim(regexp_replace(regexp_replace(coalesce(p_origem_lead, ''), '[[:cntrl:]]+', ' ', 'g'), '[[:space:]]+', ' ', 'g')),
      80
    ),
    ''
  );
  v_origem_informada text := nullif(
    left(
      btrim(regexp_replace(regexp_replace(coalesce(p_origem_informada, ''), '[[:cntrl:]]+', ' ', 'g'), '[[:space:]]+', ' ', 'g')),
      80
    ),
    ''
  );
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
    origem,
    origem_lead,
    origem_informada
  ) values (
    p_submission_id,
    v_nome,
    v_email,
    v_empresa,
    v_segmento,
    v_cargo,
    v_whatsapp,
    true,
    p_origem,
    v_origem_lead,
    v_origem_informada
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

comment on function public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text, text, text) is
  'Registra uma inscrição do Webinar MyFly com validação, idempotência, bloqueio de e-mail duplicado, origem do lead e origem informada.';

revoke all on function public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text, text, text)
  from public, anon, authenticated;
grant execute on function public.registrar_inscricao(uuid, text, text, text, text, text, text, boolean, text, text, text)
  to service_role;

-- Atualiza o cache do PostgREST para a função recém-criada.
notify pgrst, 'reload schema';
