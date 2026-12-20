# BIBLIOTHECA — *In Libris, Lux.*

Biblioteca digital comunitária com **estante 3D** (Three.js), **leitor PDF** com
virada de página (PDF.js), painel do bibliotecário e editor de temas.

**Como a comunidade usa:** o acervo vive numa **única conta do Google Drive**
(a conta universal), conectada uma só vez pelo bibliotecário. A galera entra
com **login Discord** e os livros já aparecem identificados (título/autor/
categoria), **em ordem alfabética** — ninguém conecta Drive próprio nem vê
tokens. Setup completo em [`docs/DISCORD_E_DRIVE.md`](docs/DISCORD_E_DRIVE.md).

Construída sobre o projeto open source
[bookshelf-animation](https://github.com/adhyaay-karnwal/bookshelf-animation),
de **Adhyaay Karnwal** (MIT). A engine 3D original —
`BriefingShelfEngine.ts`, `BriefingBookshelf.tsx`, `BriefingOpenOverlay.tsx`,
`book-motion.ts`, `book-open-motion.ts` — foi preservada e adaptada: as
prateleiras semanais de "briefings" viraram estantes por categoria/autor, com
livros reais, capas, lombadas e a mesma coreografia de selecionar, retirar,
abrir e devolver o volume.

## O que já funciona

- **Estante 3D** navegável por mouse, touch e teclado (←/→/Enter/Esc), com
  livros de capa, contracapa e lombada; o volume sai da prateleira, aproxima-se
  da câmera e abre até o leitor; ao fechar, retorna ao lugar.
- **Acervo real de domínio público**: 15 obras (Machado de Assis, Mary Shelley,
  Bram Stoker, Jane Austen, Lewis Carroll, Nietzsche, Whitman…) em PDFs reais
  gerados em `public/books/` (não versionados) a partir dos textos do
  [Project Gutenberg](https://www.gutenberg.org) por
  `scripts/generate-seed-pdfs.py` (cada PDF traz página de atribuição e
  sumário embutido). Capas da cena 3D são geradas com título/autor/categoria;
  uploads usam a **primeira página do PDF como capa**.
- **Login Discord** (OAuth2 oficial, sessão httpOnly, restrição opcional a
  um servidor via `DISCORD_GUILD_ID`) com tela de entrada própria; sem
  credenciais, mostra a configuração pendente — nenhum login simulado.
  Favoritos, progresso e marcadores são salvos **por usuário Discord** no
  servidor (SQLite), com fallback local quando não há backend.
- **Catálogo em ordem alfabética por padrão** (pt-BR, ignorando acentos e
  artigo inicial), busca sem acento/caixa, filtro por categoria e outras
  ordenações (categoria/autor/ano/recentes) reorganizando a estante.
- **Upload local de PDF**: extrai título/autor/páginas/capa com PDF.js e guarda
  arquivo + metadados no **IndexedDB** do navegador.
- **Leitor PDF** (`src/reader/PdfReader.tsx`): renderização sob demanda (só as
  páginas visíveis + próxima dupla), duas páginas no desktop e uma no celular
  em retrato, virada de folha animada em CSS 3D, zoom, busca no texto, sumário
  (outline do PDF), marcadores, tela cheia, barra de progresso clicável,
  continuar da última página, teclado/touch/mouse e som de papel opcional
  sintetizado via WebAudio (sem arquivo externo).
- **Painel do bibliotecário** (`#/admin`): visão geral, CRUD de livros e
  categorias, upload, editor de temas, configuração do Drive e registros.
- **Editor de temas em tempo real** com persistência e 5 presets — Gótico
  Dourado, Biblioteca Clássica, Dark Academia, Minimalista e Roxo Imperial —
  incluindo cores que tingem a cena 3D (fundo, madeira, luz), fontes, bordas e
  modo de desempenho reduzido (pixel ratio 1, sem sombras; a animação também
  pausa com a aba oculta).
- **Backend** (`server/`, Express + `googleapis` + SQLite `node:sqlite`):
  Drive universal via OAuth2 oficial (`drive.readonly`), seleção de pasta,
  sincronização recursiva com subpastas virando categorias, **identificação
  automática de título/autor/ano** (nome do arquivo + metadados do Drive;
  correções do bibliotecário viram overrides que sobrevivem ao sync), diff
  de novos/alterados/removidos, stream do PDF só para logados (tokens nunca
  chegam ao frontend), CORS restrito com credentials e admin por
  `ADMIN_TOKEN` e/ou `DISCORD_ADMIN_IDS`. **Sem credenciais, nada é
  simulado**: pendências na tela e 503 nas rotas. Passo a passo em
  [`docs/DISCORD_E_DRIVE.md`](docs/DISCORD_E_DRIVE.md).

## O que ainda depende de você / limitações honestas

- **Credenciais que só você pode criar**: app no Discord Developer Portal
  (`DISCORD_CLIENT_ID/SECRET/REDIRECT_URI` + `SESSION_SECRET`) e credencial
  OAuth do Google Cloud para a conta universal do acervo
  (`GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI`), além de `ADMIN_TOKEN` e/ou
  `DISCORD_ADMIN_IDS` — ver `.env.example` e `docs/DISCORD_E_DRIVE.md`
  (redirects locais exatos incluídos). Sem backend/credenciais, o site roda
  em **demonstração local rotulada** com o acervo de domínio público.
- Tema visual e uploads locais ainda são **deste navegador**
  (localStorage/IndexedDB); acervo, identificação, overrides e biblioteca
  pessoal por usuário Discord já são compartilhados pelo servidor.
- O backend é de **instância única**: SQLite + JSON em `server/data/` (fora
  do git) e refresh token protegido por permissão de arquivo. Escalar para
  várias instâncias pede Postgres, token criptografado em repouso (KMS) e
  HTTPS (obrigatório em produção para os cookies/redirects).
- **SdFlip**: não foi localizada licença open source verificável para uso
  livre/comercial; por isso o flip é implementação própria sobre o PDF.js
  (sem AnyFlip/Publuu/Toombler). Se a comunidade adquirir uma licença, a troca
  fica isolada em `src/reader/PdfReader.tsx`.
- O leitor renderiza páginas em canvas (sem camada de texto selecionável nesta
  v1; a busca no texto funciona). Capas do Drive ainda são procedurais (o
  backend não gera miniatura da 1ª página nesta versão).
- Sincronização do Drive é manual (botão no admin), sem webhook/agendamento.

## Como rodar

Pré-requisitos: Node 22.5+ (SQLite embutido `node:sqlite`) e npm.

```bash
npm install
npm run dev          # frontend em http://localhost:5173
```

Backend Discord + Drive universal (em outro terminal):

```bash
cp .env.example .env # preencha Discord + Google (docs/DISCORD_E_DRIVE.md)
npm run server:dev   # http://127.0.0.1:8787
```

Outros scripts:

```bash
npm run build        # typecheck + build de produção em dist/
npm run preview      # serve o build
npm run typecheck    # frontend + servidor
npm test             # testes (motion original, catálogo, servidor)
npm run server:build # compila o backend para server/dist/
npm run server:start # roda o backend compilado
npm run seed:pdfs    # regenera os 15 PDFs em public/books/ (pip install reportlab)
# só alguns: python3 scripts/generate-seed-pdfs.py --only dom-casmurro,frankenstein,alice-wonderland
```

Em desenvolvimento, o frontend procura o backend em `http://localhost:8787`;
para outro endereço, defina `VITE_API_URL` (ex.: num `.env.local`). Num build
de produção **sem** `VITE_API_URL` (ex.: GitHub Pages), o site abre em
demonstração pública rotulada, sem tentar falar com backend nenhum.

## Arquitetura

```
src/
  App.tsx                     # sala principal: busca, filtros, estante, detalhe
  components/
    BriefingBookshelf.tsx     # wrapper React da engine 3D (original, adaptado)
    BriefingOpenOverlay.tsx   # expansão página 3D → leitor (original, adaptado)
    AdminPanel.tsx            # painel do bibliotecário + temas + Drive
  shelf/
    BriefingShelfEngine.ts    # cena Three.js, interação e animação (original)
    book-motion.ts            # poses shelve/present/scroll (original)
    book-open-motion.ts       # fases spread → expand (original)
    brief-cover-art.ts        # capas Canvas2D (adaptado p/ título/autor/categoria)
    week-layout.ts            # agrupamento original por semana (fallback)
  reader/PdfReader.tsx        # leitor PDF.js com flip próprio
  lib/
    library.ts                # catálogo-semente, temas, busca/ordenação (puro, testado)
    store.ts                  # IndexedDB (uploads)
    pdf.ts                    # abertura/metadados/capa via PDF.js
server/
  src/index.ts                # Express: Discord OAuth, Drive universal, sync, stream
  src/auth.ts                 # config Discord, cookie de sessão, validação (testado)
  src/db.ts                   # SQLite: usuários, sessões, biblioteca pessoal, overrides
  src/identify.ts             # identificação título/autor/ano + ordem alfabética (testado)
  src/catalog.ts              # lógica pura de catálogo/diff (testada)
  src/*.test.ts
scripts/generate-seed-pdfs.py # PDFs de domínio público a partir do Gutenberg
public/books/                 # PDFs gerados (não versionados) + manifest.json
docs/DEPLOY.md                # estado das APIs, publicação e plano de banco
  DISCORD_E_DRIVE.md          # setup Discord + Drive universal passo a passo
  GOOGLE_DRIVE.md             # detalhe da parte Google
```

Detalhes em [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Deploy

### GitHub Pages (frontend público)

O repositório já traz o workflow
[`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml):
a cada push na `main` ele roda typecheck + testes, **gera apenas 3 PDFs de
demonstração** (Dom Casmurro, Frankenstein e Alice's Adventures in
Wonderland — os binários não são versionados) com o catálogo do build
restrito aos mesmos 3 (`VITE_SEED_BOOKS`), faz o build e publica `dist/`
no GitHub Pages. Estado honesto da tentativa de ligar Discord/Drive e o
plano de banco de dados estão em [`docs/DEPLOY.md`](docs/DEPLOY.md). Para ativar,
no repositório: **Settings → Pages → Build and deployment → Source:
GitHub Actions**. A URL deste repositório
([Japa0808/BIBLIOTHECA](https://github.com/Japa0808/BIBLIOTHECA)) é
**https://japa0808.github.io/BIBLIOTHECA/** — o workflow já builda com a
base `/BIBLIOTHECA/`, e a rota do bibliotecário continua sendo `#/admin`.

> **Limite honesto:** o GitHub Pages só serve arquivos estáticos — o
> **backend não roda lá**. Sem backend conectado, o site publicado é uma
> **demonstração pública rotulada** com 3 clássicos de domínio público:
> estante 3D, leitor, busca, favoritos e uploads locais funcionam, mas
> **login Discord e o acervo do Drive universal não**, porque dependem do
> servidor. Nenhum login é simulado.

### Backend (login Discord + Drive universal de verdade)

- Hospede `server/` numa plataforma Node 22.5+ com **HTTPS**
  (`npm run server:build && npm run server:start`), com o `.env`
  preenchido **só lá** (`NODE_ENV=production`) e `server/data/` (ou
  `DATA_DIR`, inclui o SQLite e o refresh token) num volume persistente.
  **Segredos nunca vão para o repositório** — o `.gitignore` já barra
  `.env`, `server/data/`, chaves e bancos locais.
- Aponte o frontend para ele: no repositório, **Settings → Secrets and
  variables → Actions → Variables**, crie `VITE_API_URL` com a URL pública
  do backend (ex.: `https://api.seu-dominio.exemplo`) e rode o workflow de
  novo. É uma variável de build, não um segredo.
- Atualize os endereços finais nos três lugares, idênticos:
  - `FRONTEND_ORIGIN` no backend = origem do site
    (neste projeto: `https://japa0808.github.io`);
  - redirect do app Discord =
    `https://<backend>/api/auth/discord/callback`;
  - redirect da credencial Google =
    `https://<backend>/api/drive/callback`.
- Se o site e o backend ficarem em domínios diferentes, defina também
  `SESSION_COOKIE_SAMESITE=None` no backend (exige HTTPS nos dois) para o
  cookie de sessão do Discord viajar entre eles.

Outras hospedagens estáticas (Vercel, Netlify, nginx) funcionam do mesmo
jeito: `npm run build` e publique `dist/`.

## Créditos e licença

- Estante 3D e animações: [bookshelf-animation](https://github.com/adhyaay-karnwal/bookshelf-animation),
  de Adhyaay Karnwal, sob licença MIT — aviso original preservado em
  [`LICENSE`](LICENSE). Inspirado, segundo o autor, pela experiência da
  [Stripe Press](https://press.stripe.com/).
- Textos do acervo-semente: [Project Gutenberg](https://www.gutenberg.org)
  (domínio público nos EUA; verifique o estatuto no seu país). Números dos
  eBooks e proveniência estão em cada PDF e no catálogo (`src/lib/library.ts`).
- PDF.js (Apache-2.0), Three.js (MIT), React (MIT), `googleapis` (Apache-2.0).
- A Bibliotheca é distribuída sob a mesma licença MIT (ver `LICENSE`).
