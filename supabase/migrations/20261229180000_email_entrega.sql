-- Webinar AGR — rastreamento da entrega do e-mail de confirmação (Resend)
-- A Edge Function "inscricoes" grava o id/status ao enviar; a Edge Function
-- "resend-webhook" atualiza o status conforme os eventos assinados do Resend.

alter table public.inscricoes
  add column if not exists email_provedor_id text null,
  add column if not exists email_status text null,
  add column if not exists email_status_atualizado_em timestamptz null;

alter table public.inscricoes
  drop constraint if exists inscricoes_email_status_check;

alter table public.inscricoes
  add constraint inscricoes_email_status_check
  check (
    email_status is null
    or email_status in ('enviado', 'entregue', 'atrasado', 'bounce', 'reclamado', 'falhou')
  );

create index if not exists inscricoes_email_provedor_id_idx
  on public.inscricoes (email_provedor_id)
  where email_provedor_id is not null;

comment on column public.inscricoes.email_provedor_id is
  'ID do e-mail no Resend, usado para correlacionar os eventos do webhook de entrega.';
comment on column public.inscricoes.email_status is
  'Status de entrega do e-mail de confirmação: enviado, entregue, atrasado, bounce, reclamado ou falhou.';
comment on column public.inscricoes.email_status_atualizado_em is
  'Quando o status de entrega do e-mail foi atualizado (envio ou webhook do Resend).';

notify pgrst, 'reload schema';
