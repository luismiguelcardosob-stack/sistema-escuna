-- =====================================================================
--  SISTEMA DA ESCUNA — banco na nuvem (Supabase)
--
--  Como usar: no Supabase, abra "SQL Editor", cole este arquivo inteiro
--  e clique em "Run". Pode rodar de novo sem problema (não apaga nada).
--
--  Depois:
--   1. Authentication > Users > "Add user": crie
--        - o usuário do BARCO (ex.: barco@suaempresa.com) com uma senha forte;
--        - o seu usuário (para usar em casa).
--   2. Rode no SQL Editor, trocando os e-mails:
--        select escuna_liberar('barco@suaempresa.com', 'Notebook do barco', false);
--        select escuna_liberar('voce@email.com', 'Luis', true);   -- true = dono
-- =====================================================================

-- Quem pode usar o sistema pela nuvem.
create table if not exists public.escuna_membros (
  user_id uuid primary key references auth.users(id) on delete cascade,
  nome    text not null,
  dono    boolean not null default false,
  criado  timestamptz not null default now()
);

create sequence if not exists public.escuna_seq;

-- Todos os dados do sistema. Cada campo guarda [hora, valor] para que
-- barco e terra possam gravar ao mesmo tempo sem um apagar o outro.
create table if not exists public.escuna_docs (
  col   text   not null,
  id    text   not null,
  f     jsonb  not null default '{}'::jsonb,
  del   bigint not null default 0,
  data  jsonb,
  seq   bigint not null default nextval('public.escuna_seq'),
  primary key (col, id)
);
create index if not exists escuna_docs_seq on public.escuna_docs (seq);
create index if not exists escuna_docs_col_data on public.escuna_docs (col, (data->>'data'));

alter table public.escuna_membros enable row level security;
alter table public.escuna_docs    enable row level security;

create or replace function public.escuna_eh_membro() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.escuna_membros where user_id = auth.uid());
$$;

drop policy if exists escuna_membros_ler on public.escuna_membros;
create policy escuna_membros_ler on public.escuna_membros for select to authenticated using (public.escuna_eh_membro());
drop policy if exists escuna_docs_ler on public.escuna_docs;
create policy escuna_docs_ler on public.escuna_docs for select to authenticated using (public.escuna_eh_membro());
-- Ninguém grava direto na tabela: só pelas funções abaixo (que conferem quem é).

create or replace function public.escuna_exige_membro() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.escuna_eh_membro() then
    raise exception 'Usuário não é membro do sistema da escuna' using errcode = '42501';
  end if;
end $$;

-- Une uma versão de documento com a que está na nuvem (vence o mais recente, campo a campo).
create or replace function public.escuna_merge_one(p_col text, p_id text, p_f jsonb, p_del bigint)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  cur_f jsonb; cur_del bigint; achou boolean;
  nf jsonb; ndel bigint; k text; v jsonb; ex jsonb; vivo jsonb; mudou boolean := false;
begin
  if p_col !~ '^[A-Za-z0-9_]{1,64}$' or p_id !~ '^[A-Za-z0-9_\-.:@]{1,200}$' then
    raise exception 'coleção ou id inválido: %/%', p_col, p_id;
  end if;
  select f, del into cur_f, cur_del from public.escuna_docs where col = p_col and id = p_id for update;
  achou := found;
  if not achou then cur_f := '{}'::jsonb; cur_del := 0; end if;
  nf := cur_f;
  ndel := greatest(cur_del, coalesce(p_del, 0));
  if ndel > cur_del then mudou := true; end if;
  for k, v in select key, value from jsonb_each(coalesce(p_f, '{}'::jsonb)) loop
    ex := nf -> k;
    if ex is null or (v->>0)::bigint > (ex->>0)::bigint then
      nf := nf || jsonb_build_object(k, v);
      mudou := true;
    end if;
  end loop;
  if achou and not mudou then return false; end if;
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into nf
    from jsonb_each(nf) where (value->>0)::bigint > ndel;
  select coalesce(jsonb_object_agg(key, value->1), '{}'::jsonb) into vivo
    from jsonb_each(nf) where jsonb_array_length(value) = 2;
  insert into public.escuna_docs as d (col, id, f, del, data, seq)
  values (p_col, p_id, nf, ndel, case when vivo = '{}'::jsonb and ndel > 0 then null else vivo end, nextval('public.escuna_seq'))
  on conflict (col, id) do update set f = excluded.f, del = excluded.del, data = excluded.data, seq = excluded.seq;
  return true;
end $$;

-- Usado pelo notebook do barco: sobe documentos com as horas de cada campo.
create or replace function public.escuna_merge(p_docs jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare d jsonb; n integer := 0;
begin
  perform public.escuna_exige_membro();
  for d in select * from jsonb_array_elements(p_docs) loop
    if public.escuna_merge_one(d->>'col', d->>'id', d->'f', coalesce((d->>'del')::bigint, 0)) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Usado pelo sistema aberto em terra: grava como o banco do Claude gravava.
create or replace function public.escuna_apply(p_ops jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  o jsonb; t bigint; f jsonb; k text; v jsonb; d bigint; i integer := 0;
begin
  perform public.escuna_exige_membro();
  t := (extract(epoch from clock_timestamp()) * 1000000)::bigint;
  for o in select * from jsonb_array_elements(p_ops) loop
    i := i + 1;
    f := '{}'::jsonb; d := 0;
    if o->>'tipo' = 'delete' then
      d := t + i;
    elsif o->>'tipo' in ('set', 'update') then
      if o->>'tipo' = 'set' then d := t + i - 1; end if;
      for k, v in select key, value from jsonb_each(coalesce(o->'dados', '{}'::jsonb)) loop
        if k !~ '^[A-Za-z0-9_]{1,64}$' then raise exception 'campo inválido: %', k; end if;
        f := f || jsonb_build_object(k, jsonb_build_array(t + i, v));
      end loop;
    else
      raise exception 'operação inválida: %', o->>'tipo';
    end if;
    perform public.escuna_merge_one(o->>'col', o->>'id', f, d);
  end loop;
end $$;

-- O barco busca o que mudou na nuvem desde a última vez.
create or replace function public.escuna_pull(p_since bigint, p_limit integer default 1000)
returns table (col text, id text, f jsonb, del bigint, seq bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.escuna_exige_membro();
  return query select d.col, d.id, d.f, d.del, d.seq from public.escuna_docs d
    where d.seq > coalesce(p_since, 0) order by d.seq limit least(greatest(coalesce(p_limit, 1000), 1), 5000);
end $$;

-- Em terra: o que mudou desde a última olhada (para atualizar a tela sozinha).
create or replace function public.escuna_changes(p_since bigint)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.escuna_exige_membro();
  if p_since is null then
    return jsonb_build_object('cols', '[]'::jsonb, 'seq', (select coalesce(max(seq), 0) from public.escuna_docs));
  end if;
  select jsonb_build_object('cols', coalesce(jsonb_agg(distinct d.col), '[]'::jsonb), 'seq', coalesce(max(d.seq), p_since))
    into r from public.escuna_docs d where d.seq > p_since;
  return r;
end $$;

-- Em terra: consultas da tela (where / orderBy / limit).
create or replace function public.escuna_query(p_col text, p_where jsonb default '[]', p_order text default null,
                                               p_desc boolean default false, p_limit integer default null)
returns table (id text, data jsonb)
language plpgsql stable security definer set search_path = public as $$
declare
  sql text; w jsonb; op text; campo text; i integer := 0; vals jsonb := '[]'::jsonb;
begin
  perform public.escuna_exige_membro();
  sql := 'select d.id, d.data from public.escuna_docs d where d.col = $1 and d.data is not null';
  for w in select * from jsonb_array_elements(coalesce(p_where, '[]'::jsonb)) loop
    campo := w->>0; op := w->>1;
    if campo !~ '^[A-Za-z0-9_]{1,64}$' then raise exception 'campo inválido'; end if;
    op := case op when '==' then '=' when '!=' then '<>' when '<' then '<' when '<=' then '<=' when '>' then '>' when '>=' then '>=' else null end;
    if op is null then raise exception 'filtro não suportado'; end if;
    sql := sql || format(' and (d.data -> %L) %s ($2 -> %s)', campo, op, i);
    vals := vals || jsonb_build_array(w->2);
    i := i + 1;
  end loop;
  if p_order is not null then
    if p_order !~ '^[A-Za-z0-9_]{1,64}$' then raise exception 'campo inválido'; end if;
    sql := sql || format(' order by (d.data -> %L) %s, d.id', p_order, case when p_desc then 'desc' else 'asc' end);
  else
    sql := sql || ' order by d.id';
  end if;
  if p_limit is not null then sql := sql || format(' limit %s', least(greatest(p_limit, 1), 100000)); end if;
  return query execute sql using p_col, vals;
end $$;

create or replace function public.escuna_get(p_col text, p_id text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.escuna_exige_membro();
  return (select d.data from public.escuna_docs d where d.col = p_col and d.id = p_id);
end $$;

create or replace function public.escuna_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', m.user_id, 'nome', m.nome, 'dono', m.dono)
  from public.escuna_membros m where m.user_id = auth.uid();
$$;

-- Liberar alguém (rodar no SQL Editor como administrador do Supabase).
create or replace function public.escuna_liberar(p_email text, p_nome text, p_dono boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  select id into u from auth.users where lower(email) = lower(p_email);
  if u is null then return 'Usuário não encontrado. Crie primeiro em Authentication > Users.'; end if;
  insert into public.escuna_membros (user_id, nome, dono) values (u, p_nome, p_dono)
  on conflict (user_id) do update set nome = excluded.nome, dono = excluded.dono;
  return 'Liberado: ' || p_email;
end $$;
revoke execute on function public.escuna_liberar(text, text, boolean) from public, anon, authenticated;
revoke execute on function public.escuna_merge_one(text, text, jsonb, bigint) from public, anon, authenticated;

grant execute on function public.escuna_merge(jsonb), public.escuna_apply(jsonb), public.escuna_pull(bigint, integer),
  public.escuna_changes(bigint), public.escuna_query(text, jsonb, text, boolean, integer), public.escuna_get(text, text),
  public.escuna_me(), public.escuna_eh_membro() to authenticated;

-- Criar acesso ao site para outra pessoa. Só um dono pode chamar.
-- Se o e-mail já tem conta, apenas libera: nunca troca a senha de ninguém.
create or replace function public.escuna_criar_acesso(p_email text, p_nome text, p_senha text, p_dono boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare u uuid; e text := lower(trim(p_email)); n text := trim(p_nome); novo boolean := false;
begin
  if not exists (select 1 from public.escuna_membros where user_id = auth.uid() and dono) then
    raise exception 'Sem permissão: só o administrador cria acessos';
  end if;
  if coalesce(n, '') = '' or length(n) > 80 then raise exception 'Informe o nome'; end if;
  if e is null or e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'E-mail inválido'; end if;
  select id into u from auth.users where lower(email) = e;
  if u is not null and exists (select 1 from public.escuna_membros where user_id = u) then
    raise exception 'Este e-mail já tem acesso ao sistema';
  end if;
  if u is null then
    if p_senha is null or length(p_senha) < 8 or octet_length(p_senha) > 72 then raise exception 'A senha precisa ter de 8 a 72 caracteres'; end if;
    u := gen_random_uuid(); novo := true;
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at, confirmation_token, recovery_token, email_change, email_change_token_new)
    values ('00000000-0000-0000-0000-000000000000', u, 'authenticated', 'authenticated', e, crypt(p_senha, gen_salt('bf', 10)), now(),
      '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', n), now(), now(), '', '', '', '');
    insert into auth.identities (user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
    values (u, u::text, 'email', jsonb_build_object('sub', u::text, 'email', e, 'email_verified', true), now(), now(), now());
  end if;
  insert into public.escuna_membros (user_id, nome, dono) values (u, n, coalesce(p_dono, false));
  return jsonb_build_object('id', u, 'novo', novo);
end $$;
revoke execute on function public.escuna_criar_acesso(text, text, text, boolean) from public, anon;
grant execute on function public.escuna_criar_acesso(text, text, text, boolean) to authenticated;

-- Fotos e backups (pasta privada "escuna").
insert into storage.buckets (id, name, public) values ('escuna', 'escuna', false) on conflict (id) do nothing;
drop policy if exists escuna_arquivos_ler on storage.objects;
create policy escuna_arquivos_ler on storage.objects for select to authenticated
  using (bucket_id = 'escuna' and public.escuna_eh_membro());
drop policy if exists escuna_arquivos_gravar on storage.objects;
create policy escuna_arquivos_gravar on storage.objects for insert to authenticated
  with check (bucket_id = 'escuna' and public.escuna_eh_membro());
drop policy if exists escuna_arquivos_trocar on storage.objects;
create policy escuna_arquivos_trocar on storage.objects for update to authenticated
  using (bucket_id = 'escuna' and public.escuna_eh_membro());
