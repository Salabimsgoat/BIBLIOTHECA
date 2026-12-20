# Google Drive universal — configuração do backend

> **Visão completa (Discord + Drive):** [`DISCORD_E_DRIVE.md`](DISCORD_E_DRIVE.md).
> Este documento detalha só a parte do Google.

O backend (`server/`, Node + Express + TypeScript) conecta **uma única**
conta do Google Drive — a conta universal do acervo, conectada uma só vez
pelo bibliotecário — via OAuth2 oficial (`googleapis`), com escopo somente
leitura (`drive.readonly`). Você escolhe uma pasta; os PDFs dela (e das
subpastas, que viram categorias) são sincronizados, identificados
(título/autor/ano) e servidos em ordem alfabética à comunidade logada com
Discord, pelo próprio backend — **o frontend nunca recebe tokens** e
usuários comuns nunca conectam Drive próprio.

> Sem credenciais, nada é simulado: `GET /api/drive/status` retorna
> `configured: false` com a lista de pendências e as rotas do Drive
> retornam `503` com mensagem clara.

## 1. Criar o projeto no Google Cloud Console

1. Acesse <https://console.cloud.google.com/> com a conta Google dona dos PDFs.
2. Crie um projeto novo (ex.: `bibliotheca`) ou selecione um existente.

## 2. Ativar a Google Drive API

1. Menu **APIs e serviços → Biblioteca**.
2. Busque **Google Drive API** e clique em **Ativar**.

## 3. Tela de consentimento OAuth

1. **APIs e serviços → Tela de permissão OAuth**.
2. Tipo de usuário: **Externo** (contas pessoais) — ou **Interno** se for
   Google Workspace e só a sua organização for conectar.
3. Preencha nome do app (ex.: `BIBLIOTHECA`), e-mail de suporte e e-mail
   do desenvolvedor.
4. Escopos: adicione `.../auth/drive.readonly`
   ("Ver e baixar todos os seus arquivos do Google Drive" — é o escopo
   somente leitura necessário para listar e baixar os PDFs da pasta).
5. Usuários de teste: enquanto o app estiver em modo **Teste**, adicione
   o seu próprio e-mail. Nesse modo o consentimento funciona, mas o
   Google pode expirar o refresh token em ~7 dias; para uso contínuo,
   publique o app (**Publicar app**) — como o escopo é sensível, o Google
   pode pedir verificação se outras pessoas forem usar.

## 4. Criar a credencial OAuth (Aplicativo da Web)

1. **APIs e serviços → Credenciais → Criar credenciais → ID do cliente OAuth**.
2. Tipo: **Aplicativo da Web**.
3. **URIs de redirecionamento autorizados** — adicione exatamente:
   - Desenvolvimento local: `http://localhost:8787/api/drive/callback`
   - Produção: `https://SEU-DOMINIO/api/drive/callback` (HTTPS obrigatório
     fora de localhost).
4. Copie o **ID do cliente** e a **Chave secreta do cliente**.

## 5. Configurar as variáveis de ambiente

Copie `.env.example` para `.env` na raiz do repositório (ou `server/.env`,
que tem precedência) e preencha:

```env
PORT=8787
HOST=127.0.0.1
FRONTEND_ORIGIN=http://localhost:5173,http://127.0.0.1:5173
GOOGLE_CLIENT_ID=<id do cliente>
GOOGLE_CLIENT_SECRET=<chave secreta>
GOOGLE_REDIRECT_URI=http://localhost:8787/api/drive/callback
ADMIN_TOKEN=<valor longo e aleatório: openssl rand -hex 32>
```

- `GOOGLE_REDIRECT_URI` precisa ser **idêntico** ao cadastrado no Console
  (mesmo esquema, host, porta e caminho), senão o Google recusa com
  `redirect_uri_mismatch`.
- `ADMIN_TOKEN` protege as rotas administrativas via header
  `x-admin-token` (comparação timing-safe). **Sem ele, essas rotas
  retornam 503** — o servidor não finge que há autenticação.
- `FRONTEND_ORIGIN` restringe o CORS (várias origens separadas por vírgula).

## 6. Subir o servidor

```bash
npm install            # dependências da raiz (express, googleapis, cors…)
npx tsc -p server/tsconfig.json   # compila para server/dist/
node server/dist/index.js
# desenvolvimento, sem compilar:
npx tsx server/src/index.ts
```

Confira: `curl http://localhost:8787/api/health` e
`curl http://localhost:8787/api/drive/status`.

## 7. Conectar, escolher a pasta e sincronizar

Todas as chamadas administrativas levam `-H "x-admin-token: $ADMIN_TOKEN"`.

```bash
# 1) Gerar a URL de consentimento e abrir no navegador (conta dona dos PDFs)
curl -H "x-admin-token: $ADMIN_TOKEN" http://localhost:8787/api/drive/auth-url

# 2) Após consentir, o Google redireciona para /api/drive/callback e o
#    servidor guarda o refresh token (só no servidor) e volta ao frontend.

# 3) Navegar pelas pastas (parentId opcional; padrão = raiz; q = busca por nome)
curl -H "x-admin-token: $ADMIN_TOKEN" "http://localhost:8787/api/drive/folders"
curl -H "x-admin-token: $ADMIN_TOKEN" "http://localhost:8787/api/drive/folders?parentId=<id>"

# 4) Selecionar a pasta publicada
curl -X POST -H "x-admin-token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"folderId":"<id-da-pasta>"}' http://localhost:8787/api/drive/folder

# 5) Sincronizar (recursivo; subpastas viram categorias)
curl -X POST -H "x-admin-token: $ADMIN_TOKEN" http://localhost:8787/api/drive/sync

# 6) Catálogo público e conteúdo (sem token)
curl http://localhost:8787/api/catalog
curl http://localhost:8787/api/books/<driveId>/content -o livro.pdf

# Logs e desconexão (admin)
curl -H "x-admin-token: $ADMIN_TOKEN" "http://localhost:8787/api/logs?limit=50"
curl -X POST -H "x-admin-token: $ADMIN_TOKEN" http://localhost:8787/api/drive/disconnect
```

## Endpoints

| Método | Rota | Admin? | Descrição |
|---|---|---|---|
| GET | `/api/health` | não | Saúde do servidor |
| GET | `/api/drive/status` | não | configured/connected/pasta/contagem/pendências (sem segredos) |
| GET | `/api/drive/auth-url` | sim | URL de consentimento OAuth (state anti-CSRF, 10 min) |
| GET | `/api/drive/callback` | state | Callback do Google; guarda o refresh token e redireciona ao frontend |
| GET | `/api/drive/folders` | sim | Subpastas de `parentId` (ou busca `q`) |
| POST | `/api/drive/folder` | sim | Seleciona a pasta publicada (trocar limpa o catálogo) |
| POST | `/api/drive/sync` | sim | Sincroniza PDFs recursivamente; retorna novos/alterados/removidos |
| GET | `/api/catalog` | sessão Discord* | Livros sincronizados, identificados e em ordem alfabética |
| GET | `/api/books/:driveId/content` | sessão Discord* | Stream do PDF — **só** se estiver no catálogo (suporta `Range`) |
| GET | `/api/auth/status` / `/api/auth/me` | não / sessão | Estado do login Discord / usuário logado |
| GET | `/api/auth/discord` + `/callback` | não | OAuth2 do Discord (state anti-CSRF, cookie httpOnly) |
| POST | `/api/auth/logout` | sessão | Encerra a sessão |
| GET/PUT | `/api/me/library` | sessão | Favoritos/progresso/marcadores do usuário |
| PUT/DELETE | `/api/admin/books/:driveId/override` | sim | Correção manual que sobrevive ao sync |
| GET | `/api/admin/users` | sim | Quem já entrou com Discord |

\* Quando o login Discord está configurado/exigido (`REQUIRE_DISCORD_AUTH`);
admin também passa. Sem auth configurada, o catálogo fica público (modo
demonstração rotulado na interface).
| POST | `/api/drive/disconnect` | sim | Revoga o token e apaga estado + catálogo |
| GET | `/api/logs` | sim | Últimos logs de sincronização/conexão |

## Onde ficam os dados

Em `server/data/` (gitignored, diretório `0700`, arquivos `0600`):

- `state.json` — refresh token da conta universal, pasta selecionada, última sync.
- `catalog.json` — livros sincronizados e identificados (título/autor/ano,
  categoria, tamanho, `modifiedTime`, `md5Checksum`, `webViewLink`).
- `bibliotheca.db` — SQLite: usuários Discord, sessões (hash), biblioteca
  pessoal de cada usuário e overrides do bibliotecário.
- `logs.json` — últimos 500 eventos.

## Limitações honestas (leia antes de publicar)

- **Instância única, um dono.** O estado é JSON local e o `ADMIN_TOKEN` é
  um segredo compartilhado — adequado para uso pessoal. Produção
  multiusuário exige banco de dados, refresh tokens **criptografados em
  repouso** (KMS/segredo de aplicação), sessão de administrador
  autenticada de verdade (login + cookie `httpOnly` ou provedor de
  identidade), HTTPS e rotação/revogação de credenciais. Não rode várias
  réplicas apontando para o mesmo `server/data/`.
- **O refresh token fica em texto puro** em `state.json` (protegido só
  pelas permissões do sistema de arquivos). Quem lê esse arquivo lê o
  Drive da conta (somente leitura). Faça backup com o mesmo cuidado — ou
  nenhum backup.
- **Acesso ao catálogo**: com o login Discord configurado (padrão), só
  membros logados veem o catálogo e baixam PDFs; com `DISCORD_GUILD_ID`,
  só membros do servidor. Sem Discord configurado, o catálogo fica público
  para quem alcança o backend (demonstração). Arquivos fora da pasta
  publicada nunca são servidos (404) em nenhum modo.
- **Só PDFs reais** (`application/pdf`). Google Docs/Sheets e atalhos do
  Drive são ignorados; exportar Docs como PDF não é feito.
- **Sem sincronização automática**: a sync é manual (`POST /api/drive/sync`).
  Mudanças no Drive só aparecem no catálogo após sincronizar. Não há
  webhook/`changes.watch` nem agendamento embutido.
- **Modo Teste do OAuth**: refresh tokens podem expirar em ~7 dias
  enquanto o app não for publicado no Console.
- `dotenv` está hoje em `devDependencies` da raiz: um
  `npm install --omit=dev` em produção quebraria a leitura do `.env`.
  Mova-o para `dependencies` (ou injete as variáveis pelo ambiente do
  processo, que têm precedência e dispensam o arquivo).
