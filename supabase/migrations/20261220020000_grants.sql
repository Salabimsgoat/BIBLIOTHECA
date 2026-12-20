-- ============================================================================
-- BIBLIOTHECA — GRANTs para o papel `authenticated` (correção)
-- ============================================================================
-- Rode este arquivo UMA vez no SQL Editor do Supabase se o projeto já foi
-- criado com uma versão do schema.sql sem os grants. É idempotente: rodar
-- de novo não quebra nada.
--
-- Sintoma sem isto: o PDF sobe para o Storage, mas o cadastro no painel
-- admin é recusado com "permission denied for table books" — sem grant, o
-- papel `authenticated` nem chega às policies de RLS. Os grants só abrem a
-- porta das tabelas para usuário logado; quem barra de verdade continua
-- sendo o RLS (só admin escreve em books, cada um só mexe nas próprias
-- linhas de favoritos/progresso/marcadores). `anon` não ganha nada.
-- ============================================================================

grant select on public.admins to authenticated;
grant select, insert, update, delete on public.books to authenticated;
grant select, insert, update, delete on public.favorites to authenticated;
grant select, insert, update, delete on public.reading_progress to authenticated;
grant select, insert, update, delete on public.bookmarks to authenticated;
grant execute on function public.is_admin() to authenticated;
