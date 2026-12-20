# Deploy e estado das APIs — BIBLIOTHECA

Registro honesto, em 20/12/2026, da tentativa de "ligar as APIs"
(Discord + Google Drive) e do que falta para a comunidade usar o acervo
real. **Nada aqui é simulado:** onde a conexão para, está escrito onde para.

## O que já foi feito e testado

- **App Discord BIBLIOTHECA criado** no Developer Portal (OAuth2 de login,
  sem bot), com o redirect local cadastrado:
  `http://localhost:8787/api/auth/discord/callback`.
- **Projeto Google Cloud criado** na conta universal do acervo, com a
  **Google Drive API ativada**, tela de consentimento externa em modo
  Teste, escopo somente leitura `drive.readonly`, a própria conta como
  usuária de teste e credencial OAuth de aplicativo da Web com o redirect
  local `http://localhost:8787/api/drive/callback`.
- **Backend testado localmente** (`server/`, Express): sobe, responde
  `/api/health` e, com os Client IDs e redirects configurados, reconhece a
  configuração dos dois apps. Ele para **exatamente** na falta de:
  `GOOGLE_CLIENT_SECRET`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET` e
  `ADMIN_TOKEN`/`DISCORD_ADMIN_IDS`.
- A pasta do acervo no Drive universal chama-se
  **BIBLIOTHECA ACERVO DIGITAL**. Subpastas dela viram categorias; os
  livros são identificados (título/autor/ano) e servidos em ordem
  alfabética pt-BR para quem entra com Discord.

## Onde a ligação para (o que ainda NÃO aconteceu)

1. **Os Client Secrets não estão em nenhum servidor.** Eles não foram
   copiados dos portais, não vão para o repositório e não devem passar
   por chat. Quem administra cola cada secret direto no `.env`/cofre da
   hospedagem do backend.
2. **O backend ainda não está hospedado.** O GitHub Pages só serve o
   frontend estático; login Discord e Drive exigem o `server/` rodando
   em Node 22.5+ com HTTPS e volume persistente para `server/data/`.
3. **A conta do Drive ainda não foi conectada ao site**: sem o secret do
   Google não há consentimento OAuth, sem consentimento não há escolha
   da pasta **BIBLIOTHECA ACERVO DIGITAL** nem sincronização — hoje são
   0 livros do Drive no catálogo. Isso não é uma falha das APIs; é a
   etapa de ligação que ainda não foi executada.
4. O app Google está em modo **Teste**: funciona para a conta de teste,
   mas o refresh token pode expirar em ~7 dias. Para uso contínuo,
   publicar o app no Google Cloud (e passar pela verificação se o Google
   pedir, por ser escopo sensível).

## Publicação atual (GitHub Pages, demonstração com 3 PDFs)

Enquanto o backend não é hospedado, o site público é uma **demonstração
rotulada** com apenas **3 PDFs** de domínio público, gerados durante o
deploy a partir do Project Gutenberg (nenhum binário versionado):

- *Dom Casmurro* — Machado de Assis
- *Frankenstein* — Mary Shelley
- *Alice's Adventures in Wonderland* — Lewis Carroll

O workflow `.github/workflows/deploy-pages.yml` gera só esses 3
(`scripts/generate-seed-pdfs.py --only ...`) e builda com
`VITE_SEED_BOOKS` nos mesmos slugs, então o catálogo publicado mostra
exatamente os livros cujo PDF existe no site. Localmente o acervo-semente
completo continua com 15 obras (`npm run seed:pdfs`).

Para ativar: push na `main` do repositório `Japa0808/BIBLIOTHECA` e, no
GitHub, **Settings → Pages → Build and deployment → Source: GitHub
Actions**. URL esperada: https://japa0808.github.io/BIBLIOTHECA/

## Banco de dados: o que já existe e o plano

- **Já existe**: SQLite embutido (`node:sqlite`, sem dependência nativa)
  em `server/data/bibliotheca.db` — usuários Discord, sessões (só o hash
  do token), favoritos/progresso/marcadores por usuário e overrides de
  identificação do bibliotecário. Catálogo do Drive, estado da conexão e
  logs ficam em JSON no mesmo diretório (permissões restritas, fora do
  git). Isso basta para **uma instância** do backend com volume
  persistente.
- **Quando hospedar para a comunidade**, o caminho planejado é:
  1. Subir o backend como está (SQLite + volume) — sem reescrever nada.
  2. Se/quando precisar de mais de uma instância ou backup gerenciado,
     migrar usuários/sessões/biblioteca pessoal/overrides para um
     **Postgres gerenciado** (ex.: o Postgres da própria hospedagem),
     mantendo as mesmas tabelas conceituais; o refresh token do Drive
     passa a ficar criptografado em repouso (segredo da aplicação/KMS),
     não em arquivo JSON.
  3. Só então considerar sincronização automática do Drive
     (webhook/agendamento); hoje ela é manual, pelo painel do
     bibliotecário.

## Checklist para ligar de verdade

1. Escolher hospedagem Node com HTTPS e volume persistente.
2. Preencher o `.env` **só lá**: IDs e redirects finais, os dois Client
   Secrets colados direto dos portais, `SESSION_SECRET` e `ADMIN_TOKEN`
   gerados, `FRONTEND_ORIGIN=https://japa0808.github.io`,
   `NODE_ENV=production` (e `SESSION_COOKIE_SAMESITE=None` se os
   domínios forem diferentes).
3. Atualizar os redirects nos portais Discord/Google para
   `https://<backend>/api/auth/discord/callback` e
   `https://<backend>/api/drive/callback` (idênticos aos do `.env`).
4. Criar a variável de Actions `VITE_API_URL` com a URL do backend e
   republicar o frontend.
5. No painel do bibliotecário: conectar a conta universal do Drive,
   selecionar a pasta **BIBLIOTHECA ACERVO DIGITAL** e sincronizar.
6. Testar com uma conta Discord da comunidade: login → estante com os
   livros identificados em ordem alfabética → leitura do PDF.
