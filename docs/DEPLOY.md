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
3. **Supabase Storage para arquivos** — PDFs e capas no bucket privado
   `books` (1 GB grátis), signed URLs curtas após login, escrita só para
   admin via RLS em `storage.objects` (`../supabase/storage.sql`). O
   Cloudflare R2 saiu do caminho: exige cartão/PayPal para ativar (sem
   Pix). Worker/R2 ficou legado/opcional em `../worker/` + [`R2.md`](R2.md)
   para migrar quando precisar de armazenamento maior.
4. **Capas** — padrão: extraída da 1ª página do PDF em boa resolução
   (estante 3D + detalhe). Alternativa: buscar na internet
   (Open Library/Google Books), colar URL ou enviar imagem; a escolhida é
   importada para o Storage pelo navegador, sem hotlink (CORS bloqueado
   vira erro claro pedindo enviar a imagem). Falha de extração → capa procedural
   com aviso no admin.
5. **UI** — cartão "título + Ler" reduzido (clamp responsivo, PC e celular)
   e botão de tela cheia rotulado no leitor (fallback imersivo honesto
   onde não há Fullscreen API, ex.: iPhone Safari).

## O que falta o Yuri fazer (nesta ordem)

1. ~~Criar o projeto no Supabase e rodar o schema~~ — **feito**
   (projeto `bibliotheca`, São Paulo; provedor Discord ativado e salvo
   pelo Yuri; callback cadastrado no Discord; Site URL/redirects salvos).
2. Rodar `supabase/storage.sql` no SQL Editor (cria o bucket privado
   `books` + policies) e inserir o próprio Discord ID na tabela `admins`.
3. Criar as variáveis de Actions `VITE_SUPABASE_URL` e
   `VITE_SUPABASE_ANON_KEY` e republicar.
4. Logar com o Discord dele, abrir **Bibliotecário** e upar os primeiros
   PDFs. Testar com uma conta comum da comunidade (lê, não upa).

Enquanto isso não acontece, o site público abre com a estante vazia e aviso
de configuração pendente — sem login/banco fingidos.

## Publicação atual

- Site: https://salabimsgoat.github.io/BIBLIOTHECA/ (GitHub Pages,
  Source: GitHub Actions; workflow roda typecheck + testes e builda com
  base `/BIBLIOTHECA/`). O workflow `.github/workflows/deploy-pages.yml`
  não sobe pela integração do GitHub (403 em workflows) — atualizar pelo
  navegador quando ele mudar (mudança desta rodada: removida a variável
  `VITE_R2_WORKER_URL` — o site não usa mais o Worker/R2).
- Repositório: `Salabimsgoat/BIBLIOTHECA` (Yuri trocou o usuário do GitHub
  de Japa0808 para Salabimsgoat).

## Legado (não é mais o caminho principal)

Backend Express + Google Drive universal (`server/`): apps Discord/Google
criados e testados localmente até a falta dos Client Secrets; pasta do
Drive **BIBLIOTHECA ACERVO DIGITAL** definida; app Google em modo Teste
(refresh token ~7 dias). Fica no repo como opção histórica
(`DISCORD_E_DRIVE.md`, `GOOGLE_DRIVE.md`), sem precisar de hospedagem
(Oracle/Fly avaliados e descartados em favor do Supabase). O desenho
Cloudflare R2 + Worker (`worker/`, `R2.md`) também é legado/opcional:
foi tirado do caminho do site porque o R2 exige cartão/PayPal para
ativar; serve de referência para migrar os arquivos quando o 1 GB do
Storage apertar.
