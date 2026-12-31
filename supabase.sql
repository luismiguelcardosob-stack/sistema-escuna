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
--        select escuna_liberar('barco@suaempresa.com', 'Notebook do barco', false, true);  -- último true = é o notebook
--        select escuna_liberar('voce@email.com', 'Luis', true);   -- true = dono
--   3. Authentication > Sign In / Providers: desligue "Allow new users to sign up".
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

-- "barco" = a conta que o notebook usa para sincronizar. Só ela e o dono movem o banco inteiro.
alter table public.escuna_membros add column if not exists barco boolean not null default false;
update public.escuna_membros set barco = true
  where not dono and nome ilike '%notebook%' and not exists (select 1 from public.escuna_membros where barco);

-- Cópia do dia: guardada sozinha antes da primeira gravação de cada dia.
create table if not exists public.escuna_copias (
  dia    date primary key,
  criado timestamptz not null default now(),
  n      integer not null,
  dados  jsonb not null
);
alter table public.escuna_copias enable row level security;

-- Ninguém lê nem grava direto nas tabelas: só pelas funções abaixo, que conferem quem é e o que pode.
drop policy if exists escuna_membros_ler on public.escuna_membros;
drop policy if exists escuna_docs_ler on public.escuna_docs;
revoke all on public.escuna_membros, public.escuna_docs, public.escuna_copias from public, anon, authenticated;
revoke all on sequence public.escuna_seq from public, anon, authenticated;

create or replace function public.escuna_eh_membro() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.escuna_membros where user_id = auth.uid());
$$;

-- =====================================================================
--  Quem pode ver e gravar o quê. As mesmas regras valem no notebook
--  (lib/regras.js): mudou aqui, mude lá também.
-- =====================================================================

-- Quem está falando: {id, nome, papel, vend}. papel = null se não é membro.
create or replace function public.escuna_quem() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', m.user_id::text, 'nome', m.nome, 'vend', a.data->>'vendedorId',
    'papel', case when m.dono then 'admin' when m.barco then 'barco'
                  when a.data->>'papel' in ('admin','gerente','caixa','funcionario','cozinha','bar','vendedor') then a.data->>'papel'
                  else 'pendente' end)
  from public.escuna_membros m
  left join public.escuna_docs a on a.col = 'acessos' and a.id = m.user_id::text
  where m.user_id = auth.uid();
$$;

create or replace function public.escuna_so(d jsonb, campos text[]) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(d) where key = any(campos);
$$;

-- O que a pessoa enxerga de um documento (null = nada).
create or replace function public.escuna_vista(q jsonb, c text, i text, d jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare p text := q->>'papel'; v text := nullif(q->>'vend', '');
begin
  if d is null or p is null then return null; end if;
  if p = 'admin' then return d; end if;
  if c = 'acessos' then return case when p = 'gerente' or i = q->>'id' then d end; end if;
  if c = 'trava' then return case when i = q->>'id' then d end; end if;
  if p in ('pendente', 'barco') or c = 'auditoria' then return null; end if;
  if p = 'gerente' then return d; end if;
  if p = 'vendedor' then
    if c = 'reservas' then
      if v is not null and d->>'vendedorId' = v then return d; end if;
      return public.escuna_so(d, array['data','barco','pessoas','status','voucher']) || '{"outro":true}'::jsonb;
    elsif c = 'passageiros' then
      return public.escuna_so(d, array['data','barco','pessoas','inteira','meia','cortesia','free']) || '{"outro":true}'::jsonb
        || case when jsonb_typeof(d->'repasse') = 'object' then jsonb_build_object('repasse', jsonb_build_object('para', d->'repasse'->'para')) else '{}'::jsonb end;
    elsif c = 'vendedores' then return case when i = v then d end;
    elsif c = 'config' then return case when i in ('geral', 'saida') then d end;
    elsif c = 'fechamentos' then return public.escuna_so(d, array['data','barco','ts']);
    end if;
    return null;
  end if;
  if c in ('contas', 'gastos', 'acertos') then return null; end if;
  if p <> 'caixa' and c = 'conferencia' then return null; end if;
  if p in ('cozinha', 'bar') and c in ('caixaDia', 'funcionarios', 'reservas', 'apagados') then return null; end if;
  if c = 'fechamentos' and p <> 'caixa' then return public.escuna_so(d, array['data','barco','ts','porNome']); end if;
  if c = 'passageiros' and p in ('cozinha', 'bar') then return d - 'telefone' - 'nsu' - 'comprovante'; end if;
  return d;
end $$;

-- true = grava · false = recusa · null = ignora em silêncio (já estava gravado).
create or replace function public.escuna_pode(q jsonb, tipo text, c text, i text, antes jsonb, d jsonb) returns boolean
language plpgsql stable set search_path = public, pg_temp as $$
declare p text := q->>'papel'; v text := nullif(q->>'vend', ''); k text;
begin
  if p is null then return false; end if;
  if c = 'auditoria' then return case when tipo <> 'set' then false when antes is not null then null else true end; end if;
  if p = 'admin' then return true; end if;
  if c in ('trava', '_dispositivos') then return i = q->>'id' and tipo <> 'delete'; end if;
  if c = 'acessos' then
    return i = q->>'id' and tipo = 'set' and coalesce(d->>'papel', '') = 'pendente' and (d - 'papel' - 'ts') = '{}'::jsonb
      and coalesce(antes->>'papel', 'pendente') = 'pendente';
  end if;
  if p in ('pendente', 'barco') then return false; end if;
  if p = 'gerente' then return not (c = 'config' and i = 'seg'); end if;
  if p = 'vendedor' then
    if c <> 'reservas' or tipo = 'delete' or v is null then return false; end if;
    -- só lança voucher novo: mudar ou cancelar pede a senha master, então é com a escuna
    if antes is not null then return case when antes = d then null else false end; end if;
    if tipo <> 'set' or d->>'vendedorId' is distinct from v or coalesce(d->>'status', '') <> 'reservado' then return false; end if;
    foreach k in array array['repasse','veio','trocou','passageiroId','presente'] loop
      if jsonb_typeof(d->k) <> 'null' then return false; end if;
    end loop;
    return coalesce(d->>'data', '') ~ '^\d{4}-\d{2}-\d{2}$'
      and d->>'data' >= to_char((now() at time zone 'America/Sao_Paulo')::date - 1, 'YYYY-MM-DD')
      and coalesce(d->>'barco', '') in ('gancho', 'caminante')
      and coalesce(jsonb_typeof(d->'pessoas'), '') = 'number' and (d->>'pessoas')::numeric between 1 and 300;
  end if;
  if c = 'vendedores' then return p = 'caixa' and tipo = 'set' and antes is null; end if;
  if c = 'remessas' then -- da casa para o barco: a equipe só confirma a chegada, uma vez
    if tipo <> 'update' or antes is null or coalesce(d->>'st', '') <> 'chegou' then return false; end if;
    if antes->>'st' = 'chegou' then return null; end if;
    if coalesce(antes->>'st', '') <> 'caminho' or (d - 'st' - 'chegou' - 'cPor' - 'cNome' - 'cTs') <> '{}'::jsonb
      or coalesce(jsonb_typeof(d->'chegou'), '') <> 'number' or coalesce(jsonb_typeof(antes->'qtd'), '') <> 'number' then return false; end if;
    return (d->>'chegou')::numeric between 0 and (antes->>'qtd')::numeric;
  end if;
  if not (c in ('lancamentos', 'saldo', 'perdas')
      or (p in ('funcionario', 'caixa') and c in ('passageiros','reservas','equipeDia','apagados','estobs','checklist','validades'))
      or (p = 'caixa' and c in ('caixaDia', 'fechamentos', 'conferencia'))) then return false; end if;
  if tipo = 'delete' then return p = 'caixa' or c in ('checklist', 'validades'); end if;
  return true;
end $$;

create or replace function public.escuna_copiar_dia() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare hj date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if exists (select 1 from public.escuna_copias where dia = hj) then return; end if;
  insert into public.escuna_copias (dia, n, dados)
    select hj, coalesce(sum(x.n), 0), coalesce(jsonb_object_agg(x.col, x.docs), '{}'::jsonb)
    from (select d.col, count(*)::integer as n, jsonb_agg(d.data || jsonb_build_object('id', d.id) order by d.id) as docs
          from public.escuna_docs d where d.data is not null group by d.col) x
    having count(*) > 0
    on conflict (dia) do nothing;
  -- guarda 14 dias seguidos e a primeira cópia de cada mês por 6 meses
  delete from public.escuna_copias c where c.dia < hj - 14
    and (c.dia < hj - 190 or exists (select 1 from public.escuna_copias m where date_trunc('month', m.dia) = date_trunc('month', c.dia) and m.dia < c.dia));
end $$;

-- Une uma versão de documento com a que está na nuvem (vence o mais recente, campo a campo).
create or replace function public.escuna_merge_one(p_col text, p_id text, p_f jsonb, p_del bigint)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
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
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; n integer := 0;
begin
  if coalesce(public.escuna_quem()->>'papel', '') not in ('barco', 'admin') then raise exception 'Sem permissão' using errcode = '42501'; end if;
  perform public.escuna_copiar_dia();
  for d in select * from jsonb_array_elements(p_docs) loop
    if public.escuna_merge_one(d->>'col', d->>'id', d->'f', coalesce((d->>'del')::bigint, 0)) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Usado pelo sistema aberto em terra: grava como o banco do Claude gravava.
create or replace function public.escuna_apply(p_ops jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o jsonb; t bigint; f jsonb; k text; v jsonb; d bigint; i integer := 0;
  q jsonb := public.escuna_quem(); antes jsonb; dados jsonb; ok boolean;
begin
  if q is null then raise exception 'Usuário não é membro do sistema da escuna' using errcode = '42501'; end if;
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) > 500 then raise exception 'gravação grande demais'; end if;
  perform public.escuna_copiar_dia();
  t := (extract(epoch from clock_timestamp()) * 1000000)::bigint;
  for o in select * from jsonb_array_elements(p_ops) loop
    i := i + 1;
    f := '{}'::jsonb; d := 0; dados := coalesce(o->'dados', '{}'::jsonb);
    if pg_column_size(dados) > 2000000 then raise exception 'gravação grande demais'; end if;
    antes := (select x.data from public.escuna_docs x where x.col = o->>'col' and x.id = o->>'id');
    ok := public.escuna_pode(q, o->>'tipo', o->>'col', o->>'id', antes, dados);
    if ok is null then continue; end if;
    if not ok then raise exception 'Sem permissão: seu acesso não permite fazer isso' using errcode = '42501'; end if;
    -- o registro da auditoria leva sempre o nome de quem está logado de verdade
    if o->>'col' = 'auditoria' then dados := dados || jsonb_build_object('uid', q->'id', 'conta', q->'nome'); end if;
    if o->>'tipo' = 'delete' then
      d := t + i;
    elsif o->>'tipo' in ('set', 'update') then
      if o->>'tipo' = 'set' then d := t + i - 1; end if;
      for k, v in select key, value from jsonb_each(dados) loop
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
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(public.escuna_quem()->>'papel', '') not in ('barco', 'admin') then raise exception 'Sem permissão' using errcode = '42501'; end if;
  return query select d.col, d.id, d.f, d.del, d.seq from public.escuna_docs d
    where d.seq > coalesce(p_since, 0) order by d.seq limit least(greatest(coalesce(p_limit, 1000), 1), 5000);
end $$;

-- Em terra: o que mudou desde a última olhada (para atualizar a tela sozinha).
create or replace function public.escuna_changes(p_since bigint)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  if not public.escuna_eh_membro() then raise exception 'Usuário não é membro do sistema da escuna' using errcode = '42501'; end if;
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
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  sql text; w jsonb; op text; campo text; i integer := 0; vals jsonb := '[]'::jsonb; q jsonb := public.escuna_quem();
begin
  if q is null then raise exception 'Usuário não é membro do sistema da escuna' using errcode = '42501'; end if;
  if q->>'papel' = 'admin' then
    sql := 'select d.id, d.data from public.escuna_docs d where d.col = $1 and d.data is not null';
  else
    -- primeiro esconde, depois filtra: assim o filtro não serve para adivinhar o que está escondido
    sql := 'select d.id, d.data from (select x.id, public.escuna_vista($3, x.col, x.id, x.data) as data from public.escuna_docs x where x.col = $1 and x.data is not null';
    for w in select * from jsonb_array_elements(coalesce(p_where, '[]'::jsonb)) loop
      if w->>0 = 'data' and w->>1 in ('==', '>=', '<=', '>', '<') and jsonb_typeof(w->2) = 'string' then
        sql := sql || format(' and (x.data->>''data'') %s %L', replace(w->>1, '==', '='), w->>2);
      end if;
    end loop;
    sql := sql || ' offset 0) d where d.data is not null';
  end if;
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
  return query execute sql using p_col, vals, q;
end $$;

create or replace function public.escuna_get(p_col text, p_id text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare q jsonb := public.escuna_quem();
begin
  if q is null then raise exception 'Usuário não é membro do sistema da escuna' using errcode = '42501'; end if;
  return (select public.escuna_vista(q, d.col, d.id, d.data) from public.escuna_docs d where d.col = p_col and d.id = p_id);
end $$;

-- Cópias diárias: só o dono vê e baixa.
create or replace function public.escuna_copias_lista() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(public.escuna_quem()->>'papel', '') <> 'admin' then raise exception 'Sem permissão' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('dia', c.dia, 'criado', c.criado, 'n', c.n) order by c.dia desc), '[]'::jsonb) from public.escuna_copias c);
end $$;
create or replace function public.escuna_copia(p_dia date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(public.escuna_quem()->>'papel', '') <> 'admin' then raise exception 'Sem permissão' using errcode = '42501'; end if;
  return (select jsonb_build_object('gerado', c.criado, 'dados', c.dados) from public.escuna_copias c where c.dia = p_dia);
end $$;

create or replace function public.escuna_me() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', m.user_id, 'nome', m.nome, 'dono', m.dono)
  from public.escuna_membros m where m.user_id = auth.uid();
$$;

-- Liberar alguém (rodar no SQL Editor como administrador do Supabase).
drop function if exists public.escuna_liberar(text, text, boolean);
create or replace function public.escuna_liberar(p_email text, p_nome text, p_dono boolean default false, p_barco boolean default false) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare u uuid;
begin
  select id into u from auth.users where lower(email) = lower(p_email);
  if u is null then return 'Usuário não encontrado. Crie primeiro em Authentication > Users.'; end if;
  insert into public.escuna_membros (user_id, nome, dono, barco) values (u, p_nome, p_dono, p_barco)
  on conflict (user_id) do update set nome = excluded.nome, dono = excluded.dono, barco = excluded.barco;
  return 'Liberado: ' || p_email;
end $$;

-- Criar acesso ao site para outra pessoa. Só um dono pode chamar.
-- Se o e-mail já tem conta, apenas libera: nunca troca a senha de ninguém.
create or replace function public.escuna_criar_acesso(p_email text, p_nome text, p_senha text, p_dono boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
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

-- Fotos e backups (pasta privada "escuna").
insert into storage.buckets (id, name, public) values ('escuna', 'escuna', false) on conflict (id) do nothing;
drop function if exists public.escuna_exige_membro();

-- Fotos: a equipe vê todas; o agente só as que ele mandou. Backups: só o dono e o notebook.
create or replace function public.escuna_arquivo_ok(p_nome text, p_dono_id text, p_acao text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p text := public.escuna_quem()->>'papel';
begin
  if p is null or p = 'pendente' then return false; end if;
  if p in ('admin', 'barco') then return true; end if;
  if p_nome not like 'blobs/%' then return false; end if;
  if p_acao = 'ler' then return p <> 'vendedor' or p_dono_id = auth.uid()::text; end if;
  return p_acao = 'gravar';
end $$;
drop policy if exists escuna_arquivos_ler on storage.objects;
create policy escuna_arquivos_ler on storage.objects for select to authenticated
  using (bucket_id = 'escuna' and public.escuna_arquivo_ok(name, owner_id, 'ler'));
drop policy if exists escuna_arquivos_gravar on storage.objects;
create policy escuna_arquivos_gravar on storage.objects for insert to authenticated
  with check (bucket_id = 'escuna' and public.escuna_arquivo_ok(name, owner_id, 'gravar'));
drop policy if exists escuna_arquivos_trocar on storage.objects;
create policy escuna_arquivos_trocar on storage.objects for update to authenticated
  using (bucket_id = 'escuna' and public.escuna_arquivo_ok(name, owner_id, 'trocar'));

-- Quem não está logado não chama nada. Quem está logado só chama o que está na lista.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as nome from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'escuna\_%' loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.nome);
  end loop;
end $$;
grant execute on function public.escuna_merge(jsonb), public.escuna_apply(jsonb), public.escuna_pull(bigint, integer),
  public.escuna_changes(bigint), public.escuna_query(text, jsonb, text, boolean, integer), public.escuna_get(text, text),
  public.escuna_me(), public.escuna_copias_lista(), public.escuna_copia(date), public.escuna_arquivo_ok(text, text, text),
  public.escuna_criar_acesso(text, text, text, boolean) to authenticated;
