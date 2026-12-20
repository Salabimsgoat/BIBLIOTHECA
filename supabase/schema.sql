-- ============================================================================
-- BIBLIOTHECA — schema do Supabase (Auth Discord + Postgres com RLS)
-- ============================================================================
-- Cole este arquivo inteiro no SQL Editor do Supabase e rode uma vez.
-- Passo a passo completo: docs/SUPABASE.md (+ docs/R2.md para os arquivos).
--
-- Arquitetura:
--   * Supabase Auth  -> login Discord da comunidade.
--   * Postgres (aqui) -> catálogo, admins, favoritos/progresso/marcadores.
--   * Cloudflare R2  -> PDFs e capas (bucket privado). A coluna
--     books.storage_path guarda a CHAVE do objeto no R2 (ex.:
--     "pdfs/<uuid>-dom-casmurro.pdf"); quem assina upload/leitura é o
--     Cloudflare Worker em worker/ — nenhum segredo vai para o frontend.
--   * O acervo começa VAZIO (decisão do bibliotecário): nenhum livro é
--     semeado aqui. Quem povoa a estante é o admin, upando pelo painel.
--
-- Segurança: RLS ligado em tudo. Usuário logado lê o catálogo e mexe só na
-- própria biblioteca pessoal; só quem estiver na tabela `admins` (pelo
-- Discord ID) insere/edita/apaga livros. A anon key é pública por desenho;
-- a service_role NUNCA vai para o frontend/repo.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Admins: bibliotecários pelo Discord ID.
-- >>> DEPOIS de rodar este SQL, insira o SEU Discord ID (Yuri):
--       insert into public.admins (discord_id, note)
--       values ('SEU_DISCORD_ID_AQUI', 'Yuri — bibliotecário');
--     Como pegar o ID: Discord → Configurações → Avançado → Modo
--     desenvolvedor (ligar) → botão direito no seu nome → Copiar ID do usuário.
-- ----------------------------------------------------------------------------
create table if not exists public.admins (
  discord_id text primary key,
  note text,
  created_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- Catálogo de livros. storage_path/cover_path são chaves no bucket R2.
-- ----------------------------------------------------------------------------
create table if not exists public.books (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  author text not null default 'Autor desconhecido',
  category text not null default 'Acervo da Comunidade',
  year int,
  description text,
  pages int,
  storage_path text not null unique,
  cover_path text,
  cover_color text,
  -- Referência externa (Open Library) p/ enriquecimento futuro; a estante
  -- não depende dela: título/capa finais vivem aqui e no R2.
  isbn text,
  openlibrary_work_key text,
  openlibrary_edition_key text,
  created_by text, -- Discord ID de quem upou
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists books_title_idx on public.books (lower(title));
create index if not exists books_category_idx on public.books (category);
create index if not exists books_author_idx on public.books (lower(author));
create index if not exists books_created_at_idx on public.books (created_at desc);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists books_touch_updated_at on public.books;
create trigger books_touch_updated_at
  before update on public.books
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- Biblioteca pessoal (por usuário logado)
-- ----------------------------------------------------------------------------
create table if not exists public.favorites (
  user_id uuid not null references auth.users (id) on delete cascade,
  book_id uuid not null references public.books (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, book_id)
);

create table if not exists public.reading_progress (
  user_id uuid not null references auth.users (id) on delete cascade,
  book_id uuid not null references public.books (id) on delete cascade,
  page int not null default 1 check (page >= 1),
  total int not null default 0 check (total >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, book_id)
);

create table if not exists public.bookmarks (
  user_id uuid not null references auth.users (id) on delete cascade,
  book_id uuid not null references public.books (id) on delete cascade,
  page int not null check (page >= 1),
  created_at timestamptz not null default now(),
  primary key (user_id, book_id, page)
);

create index if not exists favorites_user_idx on public.favorites (user_id);
create index if not exists reading_progress_user_idx on public.reading_progress (user_id);
create index if not exists bookmarks_user_idx on public.bookmarks (user_id);

-- ----------------------------------------------------------------------------
-- Quem é admin? Confere o Discord ID do JWT contra a tabela admins.
-- No provedor Discord do Supabase Auth, o id vem em
-- user_metadata.provider_id (fallback: user_metadata.sub).
-- security definer para a policy não depender de leitura direta da tabela.
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.admins a
    where a.discord_id = coalesce(
      auth.jwt() -> 'user_metadata' ->> 'provider_id',
      auth.jwt() -> 'user_metadata' ->> 'sub'
    )
  );
$$;

-- ----------------------------------------------------------------------------
-- RLS
-- ----------------------------------------------------------------------------
alter table public.admins enable row level security;
alter table public.books enable row level security;
alter table public.favorites enable row level security;
alter table public.reading_progress enable row level security;
alter table public.bookmarks enable row level security;

-- admins: autenticado pode ler (o frontend/Worker conferem quem é admin);
-- ninguém escreve pela API — só pelo SQL Editor/painel do Supabase.
drop policy if exists admins_select_authenticated on public.admins;
create policy admins_select_authenticated
  on public.admins for select
  to authenticated
  using (true);

-- books: comunidade logada lê; só admin escreve.
drop policy if exists books_select_authenticated on public.books;
create policy books_select_authenticated
  on public.books for select
  to authenticated
  using (true);

drop policy if exists books_insert_admin on public.books;
create policy books_insert_admin
  on public.books for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists books_update_admin on public.books;
create policy books_update_admin
  on public.books for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists books_delete_admin on public.books;
create policy books_delete_admin
  on public.books for delete
  to authenticated
  using (public.is_admin());

-- biblioteca pessoal: cada um só vê/mexe nas próprias linhas.
drop policy if exists favorites_own on public.favorites;
create policy favorites_own
  on public.favorites for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists reading_progress_own on public.reading_progress;
create policy reading_progress_own
  on public.reading_progress for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists bookmarks_own on public.bookmarks;
create policy bookmarks_own
  on public.bookmarks for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================================================================
-- Alternativa documentada (NÃO é o caminho principal): Supabase Storage.
-- O desenho atual guarda PDFs/capas no Cloudflare R2 (10 GB grátis, sem
-- egress cobrado) via Worker assinador — ver docs/R2.md. Se um dia quiser
-- voltar para o Storage do Supabase, crie um bucket PRIVADO chamado
-- `books` e policies equivalentes (select p/ autenticados, escrita só
-- is_admin()) em storage.objects. Nada disso é criado por este SQL.
-- ============================================================================
