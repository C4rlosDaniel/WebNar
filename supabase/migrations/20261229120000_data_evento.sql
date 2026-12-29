-- Webinar AGR — data e horário do evento configuráveis pelo painel
-- A landing pública lê a linha do evento com a chave publishable; somente
-- o painel (via servidor local ou Edge Function autenticada) grava.

create table if not exists public.evento_config (
  evento text primary key check (evento ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  data date not null check (data between date '2000-01-01' and date '2100-12-31'),
  hora time without time zone not null,
  atualizado_em timestamptz not null default now()
);

comment on table public.evento_config is
  'Data e horário de exibição do evento (horário de Brasília). Leitura pública; escrita apenas pelo backend.';

alter table public.evento_config enable row level security;

revoke all on table public.evento_config from public, anon, authenticated;
grant select on table public.evento_config to anon, authenticated;
grant select, insert, update, delete on table public.evento_config to service_role;

drop policy if exists "evento_config_leitura_publica" on public.evento_config;
create policy "evento_config_leitura_publica"
  on public.evento_config
  for select
  to anon, authenticated
  using (true);

insert into public.evento_config (evento, data, hora)
values ('webinar-myfly-2026-12-25', '2027-01-06', '17:00')
on conflict (evento) do nothing;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'evento_config'
  ) then
    alter publication supabase_realtime add table public.evento_config;
  end if;
end
$$;
