# Deploy e estado — BIBLIOTHECA

Atualizado em 20/12/2026. **Nada aqui é simulado:** onde a ligação para,
está escrito onde para.

## Desenho atual (decisões do Yuri)

1. **Acervo do zero** — os livros antigos/de demonstração foram removidos.
   Nenhum PDF de livro é versionado nem gerado no deploy; a estante começa
   vazia, com estado vazio no tema da casa, e o admin upa os PDFs do zero
   pelo painel quando tudo estiver ligado.
2. **Supabase como banco** — Auth Discord + Postgres (catálogo, admins,
   favoritos/progresso/marcadores) com RLS. Sem hospedar backend próprio.
   Guia: [`SUPABASE.md`](SUPABASE.md) · SQL: `../supabase/schema.sql`.
3. **Cloudflare R2 para arquivos** — PDFs e capas em bucket privado
   (10 GB grátis, egress zero), via Worker assinador em `../worker/`
   (valida JWT do Supabase, confere admin, URLs assinadas curtas, CORS
   restrito, importação de capa com anti-SSRF). Guia: [`R2.md`](R2.md).
4. **Capas** — padrão: extraída da 1ª página do PDF em boa resolução
   (estante 3D + detalhe). Alternativa: buscar na internet
   (Open Library/Google Books), colar URL ou enviar imagem; a escolhida é
   importada para o R2, sem hotlink. Falha de extração → capa procedural
   com aviso no admin.
5. **UI** — cartão "título + Ler" reduzido (clamp responsivo, PC e celular)
   e botão de tela cheia rotulado no leitor (fallback imersivo honesto
   onde não há Fullscreen API, ex.: iPhone Safari).

## O que falta o Yuri fazer (nesta ordem)

1. Criar o projeto no **Supabase**, rodar `supabase/schema.sql` e inserir o
   próprio Discord ID na tabela `admins`.
2. Ativar o provedor **Discord** no Supabase Auth (app BIBLIOTHECA já
   criado, Client ID `1584071782355435582`; o Client Secret é colado direto
   no painel do Supabase) e cadastrar o callback
   `https://<projeto>.supabase.co/auth/v1/callback` no Discord Developer
   Portal + Site URL/redirects do site no Supabase.
3. Criar conta **Cloudflare**, bucket R2 privado `bibliotheca-books`, CORS
   do bucket e token de API com escopo no bucket.
4. Publicar o **Worker** (`wrangler deploy` em `worker/`), com os secrets
   do R2 só no Worker.
5. Criar as variáveis de Actions `VITE_SUPABASE_URL`,
   `VITE_SUPABASE_ANON_KEY` e `VITE_R2_WORKER_URL` e republicar.
6. Logar com o Discord dele, abrir **Bibliotecário** e upar os primeiros
   PDFs. Testar com uma conta comum da comunidade (lê, não upa).

Enquanto isso não acontece, o site público abre com a estante vazia e aviso
de configuração pendente — sem login/banco fingidos.

## Publicação atual

- Site: https://salabimsgoat.github.io/BIBLIOTHECA/ (GitHub Pages,
  Source: GitHub Actions; workflow roda typecheck + testes e builda com
  base `/BIBLIOTHECA/`). O workflow `.github/workflows/deploy-pages.yml`
  não sobe pela integração do GitHub (403 em workflows) — atualizar pelo
  navegador quando ele mudar (mudanças desta rodada: removidas as etapas
  Python/seed e `VITE_SEED_BOOKS`; adicionadas `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY`, `VITE_R2_WORKER_URL`).
- Repositório: `Salabimsgoat/BIBLIOTHECA` (Yuri trocou o usuário do GitHub
  de Japa0808 para Salabimsgoat).

## Legado (não é mais o caminho principal)

Backend Express + Google Drive universal (`server/`): apps Discord/Google
criados e testados localmente até a falta dos Client Secrets; pasta do
Drive **BIBLIOTHECA ACERVO DIGITAL** definida; app Google em modo Teste
(refresh token ~7 dias). Fica no repo como opção histórica
(`DISCORD_E_DRIVE.md`, `GOOGLE_DRIVE.md`), sem precisar de hospedagem
(Oracle/Fly avaliados e descartados em favor de Supabase + R2).
