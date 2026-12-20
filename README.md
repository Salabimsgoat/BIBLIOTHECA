# BIBLIOTHECA — *In Libris, Lux.*

Biblioteca digital comunitária com **estante 3D** (Three.js), **leitor PDF**
com virada de página (PDF.js) e painel do bibliotecário.

**Site:** https://salabimsgoat.github.io/BIBLIOTHECA/

**Como a comunidade usa:** a galera entra com **login Discord** e os livros
já aparecem identificados, **em ordem alfabética**. O acervo **começa do
zero** (sem livros de demonstração): quem povoa a estante é o bibliotecário
(admin), upando os PDFs pelo painel. Conta comum lê, favorita e continua de
onde parou — mas não upa nada, e a trava é o banco (RLS), não só a tela.

## Arquitetura (caminho principal)

- **Supabase** — Auth com provedor Discord + Postgres (catálogo, admins,
  favoritos/progresso/marcadores) + **Storage** (PDFs e capas no bucket
  privado `books`, 1 GB grátis, signed URLs curtas), tudo com Row Level
  Security. Passo a passo: [`docs/SUPABASE.md`](docs/SUPABASE.md) · SQL:
  [`supabase/schema.sql`](supabase/schema.sql) +
  [`supabase/storage.sql`](supabase/storage.sql)
- **GitHub Pages** — o frontend estático (workflow em
  `.github/workflows/deploy-pages.yml`). Nenhum PDF de livro é versionado
  nem gerado no deploy.
- **Capas:** padrão é a capa **extraída da 1ª página do PDF** (boa
  resolução, aparece na estante 3D e no detalhe). Alternativa da internet:
  buscar em Open Library/Google Books, colar URL ou enviar imagem — a
  escolhida é **importada para o Storage** pelo navegador, sem hotlink
  (se o site da capa bloquear CORS, a tela pede para enviar a imagem).
  Se a extração falhar, capa procedural com aviso e opção de buscar na net.
- **Legado opcional:** o backend Express + Google Drive universal
  (`server/`, [`docs/DISCORD_E_DRIVE.md`](docs/DISCORD_E_DRIVE.md)) e o
  desenho Cloudflare R2 + Worker (`worker/`, [`docs/R2.md`](docs/R2.md) —
  o R2 exige cartão/PayPal para ativar, sem Pix) continuam no repo, mas
  não são o caminho principal nem precisam de hospedagem. O R2 fica como
  referência para migrar os arquivos quando o 1 GB do Storage apertar.

Sem as variáveis do Supabase, o site abre com a **estante vazia** e aviso
honesto de configuração pendente — nenhum login, banco ou upload é simulado.

## O que funciona

- **Estante 3D** por mouse, touch e teclado; o livro sai da prateleira,
  aproxima-se da câmera e abre até o leitor; ao fechar, volta ao lugar.
  Cartão do livro selecionado (título + botão Ler) compacto no PC e celular.
- **Leitor PDF** (PDF.js): renderização sob demanda, duas páginas no desktop
  e uma no celular, virada de folha em CSS 3D, zoom, busca no texto, sumário,
  marcadores, **botão de tela cheia rotulado** (com fallback imersivo honesto
  onde o navegador não permite fullscreen de elemento, ex.: iPhone Safari),
  progresso clicável e continuar da última página.
- **Catálogo** em ordem alfabética pt-BR por padrão (ignora acentos/artigo
  inicial), busca sem acento, categorias e outras ordenações.
- **Painel do bibliotecário** (`#/admin`, só admin logado): arrastar/soltar
  PDFs, extração automática de título/autor/páginas/capa, campos editáveis,
  escolha de capa (PDF/internet/URL/arquivo) com prévia, progresso de upload,
  lista com editar/excluir (apaga também do Storage).
- **Editor de temas** com 5 presets (Gótico Dourado, Biblioteca Clássica,
  Dark Academia, Minimalista, Roxo Imperial) — hoje por navegador.

Construída sobre o projeto open source
[bookshelf-animation](https://github.com/adhyaay-karnwal/bookshelf-animation),
de **Adhyaay Karnwal** (MIT); a engine 3D original foi preservada e adaptada.

## Como rodar

Pré-requisitos: Node 22.5+ e npm.

```bash
npm install
npm run dev          # frontend em http://localhost:5173 (estante vazia sem config)
npm run typecheck    # frontend + servidor legado + worker
npm test             # testes (catálogo, Supabase helpers, worker, legado)
npm run build        # build de produção em dist/
```

Para ligar login + acervo localmente, crie um `.env.local` com
`VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`
(ver `.env.example` e os guias). No GitHub Pages, as mesmas variáveis vão em
**Settings → Secrets and variables → Actions → Variables**.

## Deploy

Push na `main` roda typecheck + testes, builda com base `/BIBLIOTHECA/` e
publica no GitHub Pages (Source: GitHub Actions). Estado e
histórico das decisões em [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Créditos e licença

- Estante 3D e animações: [bookshelf-animation](https://github.com/adhyaay-karnwal/bookshelf-animation)
  (MIT, aviso preservado em [`LICENSE`](LICENSE)).
- PDF.js (Apache-2.0), Three.js (MIT), React (MIT),
  `@supabase/supabase-js` (MIT).
- Capas buscadas na internet vêm de Open Library Covers e Google Books;
  a imagem escolhida é importada para o Storage da comunidade.
- A Bibliotheca é distribuída sob a mesma licença MIT (ver `LICENSE`).
