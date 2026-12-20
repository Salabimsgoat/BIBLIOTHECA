# Arquitetura — Bibliotheca

Mapa de alto nível. A base é o
[bookshelf-animation](https://github.com/adhyaay-karnwal/bookshelf-animation)
(MIT, Adhyaay Karnwal): a engine 3D foi preservada e o conteúdo demonstrativo
("briefings por semana") foi substituído por um catálogo de biblioteca.

## Camadas

```
App (sala principal / #/admin)
├── BriefingBookshelf          React + ciclo de vida do canvas
│   └── BriefingShelfEngine    cena Three.js + loop de animação
│       ├── book-motion        poses shelve / present / scroll-lift
│       ├── book-open-motion   fases spread → expand + readerRect
│       ├── brief-cover-art    texturas Canvas2D (capa/lombada/contracapa)
│       └── week-layout        agrupamento original (fallback sem groupKey)
├── BriefingOpenOverlay        painel que expande do readerRect p/ tela cheia
│   └── PdfReader              PDF.js sob demanda + flip CSS 3D próprio
└── AdminPanel                 CRUD, temas, Drive, logs

server/ (Node 22.5+ + Express + googleapis + SQLite node:sqlite)
├── Discord OAuth2             identify (+guilds.members.read se restringir servidor)
│                              sessão httpOnly assinada; hash do token no SQLite
├── Drive universal            UMA conta do bibliotecário; refresh token só no servidor
├── Sync + identificação       subpastas → categorias; título/autor/ano do nome/
│                              metadados; overrides do admin sobrevivem ao sync
├── Catálogo A–Z               ordem alfabética pt-BR; exige login quando configurado
└── Rotas admin                ADMIN_TOKEN e/ou DISCORD_ADMIN_IDS; sem nada → 503
```

## Fluxo de dados

1. Fontes do catálogo: o **acervo compartilhado** é o catálogo sincronizado
   do Drive universal (`GET /api/catalog`, com sessão Discord quando a auth
   está configurada) — ele **substitui** o acervo-semente de demonstração
   (`SEED_BOOKS`, PDFs em `public/books/`, só aparece sem backend/login,
   rotulado como demonstração). Uploads locais (IndexedDB) somam-se nos dois
   modos. Edições do admin sobre livros do Drive viram *overrides* no SQLite
   do servidor; sobre seed, overrides em localStorage; uploads, no IndexedDB.
   Favoritos/progresso/marcadores de quem está logado sincronizam com
   `/api/me/library` (fallback local sem backend).
2. Busca/filtro/ordenação (`lib/library.ts`, lógica pura testada) produz a
   lista da estante; `shelfGroup` decide a prateleira de cada livro conforme a
   ordenação (categoria, autor ou prateleiras de 8).
3. `BriefingBookshelf` converte `LibraryBook` → `ShelfBriefBook` (espessura
   pelo nº de páginas, capa extraída quando existe) e a engine monta a cena.
   Mudanças de estrutura (catálogo/tema) remontam a engine; edições de capa
   usam `updateBooks`.
4. Ao abrir, a engine emite `BookOpenTransition` (`expand`, `readerRect`) e o
   overlay expande o leitor a partir da página 3D — a transição original.
5. O leitor baixa o PDF (arquivo local, blob do IndexedDB ou stream do
   backend) e renderiza sob demanda com PDF.js; progresso/marcadores persistem
   em localStorage.

## Decisões

- **Engine imperativa, sem React Three Fiber**: mantido do original — é uma
  classe única (~2,3k linhas) afinada para a coreografia da estante.
- **Flip próprio em vez de SdFlip**: sem licença open source verificável do
  SdFlip; o flip CSS 3D sobre canvas do PDF.js mantém renderização sob
  demanda (bibliotecas de flipbook clássicas exigem todas as páginas no DOM).
- **Persistência**: SQLite no servidor (usuários Discord, sessões,
  biblioteca pessoal, overrides) + JSON do Drive em `server/data/`;
  localStorage (tema, logs, fallback de favoritos/progresso) + IndexedDB
  (PDFs enviados). Tema compartilhado p/ toda a comunidade é passo futuro.
- **Segredos só no backend**: o frontend nunca recebe tokens do Google nem
  do Discord (sessão é cookie httpOnly); o `ADMIN_TOKEN` digitado no admin
  fica em `sessionStorage` e vai só no header das chamadas administrativas.
- **Ordem alfabética como padrão**: collation pt-BR sem acento/artigo
  inicial, mesma regra no backend (`identify.ts`) e no frontend
  (`library.ts`), para a estante nascer A–Z para quem entra.
- **Desempenho**: pixel ratio limitado (1,5 mobile / 1,75 desktop; 1 no modo
  reduzido, que também desliga sombras), pausa com aba oculta, leitor e admin
  em chunks lazy, PDF.js fora do bundle inicial.
