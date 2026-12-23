-- Webinar MyFly — acesso autenticado ao painel de inscrições
-- O painel publicado usa Supabase Auth. Apenas usuários previamente
-- cadastrados em public.painel_admins podem ler as inscrições; a gravação
-- continua centralizada nas Edge Functions com chave de serviço.

create table public.painel_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  criado_em timestamptz not null default now()
);

comment on table public.painel_admins is
  'Usuários do Supabase Auth autorizados a acessar o painel de inscrições do Webinar MyFly.';

alter table public.painel_admins enable row level security;

revoke all on table public.painel_admins from public, anon, authenticated;
grant select on table public.painel_admins to authenticated;
grant all on table public.painel_admins to service_role;

drop policy if exists "admin le o proprio vinculo" on public.painel_admins;
create policy "admin le o proprio vinculo"
  on public.painel_admins
  for select
  to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.is_painel_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.painel_admins
    where user_id = auth.uid()
  );
$$;

comment on function public.is_painel_admin() is
  'Retorna verdadeiro somente para usuários autenticados presentes em public.painel_admins.';

revoke all on function public.is_painel_admin() from public, anon;
grant execute on function public.is_painel_admin() to authenticated, service_role;

-- O painel publicado lê a tabela diretamente pelo navegador com RLS.
-- Nenhum usuário authenticated recebe insert/update/delete.
grant select on table public.inscricoes to authenticated;

drop policy if exists "admins do painel leem inscricoes" on public.inscricoes;
create policy "admins do painel leem inscricoes"
  on public.inscricoes
  for select
  to authenticated
  using (public.is_painel_admin());

notify pgrst, 'reload schema';
