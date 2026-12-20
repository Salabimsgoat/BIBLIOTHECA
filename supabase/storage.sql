-- ============================================================================
-- BIBLIOTHECA — Supabase Storage: bucket privado "books" (PDFs e capas)
-- ============================================================================
-- Rode este arquivo UMA vez no SQL Editor do Supabase, depois do
-- schema.sql (ele usa public.is_admin()). É idempotente: rodar de novo
-- não quebra nada. No projeto já criado (schema rodado), é só este arquivo
-- que falta para o upload/leitura funcionarem.
--
-- Segurança: bucket PRIVADO. Comunidade logada lê (signed URLs curtas);
-- só admin (tabela public.admins, pelo Discord ID) insere/edita/apaga.
-- A anon/publishable key é pública por desenho — quem barra é o RLS.
-- Limite do plano Free: 1 GB de arquivos (PDFs + capas) e egress mensal
-- limitado; quando apertar, migrar para um armazenamento maior (o desenho
-- antigo com Cloudflare R2 ficou documentado em docs/R2.md).
-- ============================================================================

-- Bucket privado "books". Limites: 50 MB por arquivo (teto do Free) e só
-- PDF/imagem — o painel já valida, isto é a trava no servidor.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'books', 'books', false, 52428800,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Leitura: qualquer usuário logado (a signed URL só nasce com sessão).
drop policy if exists "books_select_authenticated" on storage.objects;
create policy "books_select_authenticated"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'books');

-- Escrita: só admin (is_admin confere o Discord ID do JWT contra admins).
drop policy if exists "books_insert_admin" on storage.objects;
create policy "books_insert_admin"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'books' and public.is_admin());

drop policy if exists "books_update_admin" on storage.objects;
create policy "books_update_admin"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'books' and public.is_admin())
  with check (bucket_id = 'books' and public.is_admin());

drop policy if exists "books_delete_admin" on storage.objects;
create policy "books_delete_admin"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'books' and public.is_admin());
