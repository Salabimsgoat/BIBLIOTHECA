# Discord + Drive universal — configuração completa

A arquitetura da Bibliotheca é esta, sem atalhos:

1. **Uma única conta do Google Drive** (a conta do bibliotecário / do acervo)
   é conectada **uma única vez** pelo administrador. Ela é o acervo
   compartilhado de todo o site.
2. **A comunidade entra com login Discord.** Ao entrar, cada pessoa já vê os
   livros dessa conta identificados (título/autor/categoria) e **em ordem
   alfabética por título**.
3. Usuários comuns **nunca** conectam Drive próprio, nunca veem tokens ou
   credenciais, e não precisam de conta Google.

Sem as credenciais abaixo, nada é simulado: a tela de entrada mostra a
configuração pendente e as rotas retornam `503` explicando o que falta.

```
Bibliotecário ──(uma vez)──► conecta Drive universal ──► escolhe pasta ──► sincroniza
                                                                              │
Comunidade ──► Entrar com Discord ──► sessão httpOnly ──► GET /api/catalog ◄──┘
                                            (livros identificados, A–Z)
                                            └──► lê PDF via /api/books/:id/content
```

---

## Parte 1 — App no Discord Developer Portal

1. Acesse <https://discord.com/developers/applications> e clique em
   **New Application** (ex.: `BIBLIOTHECA`).
2. Em **OAuth2 → General**, copie o **Client ID** e o **Client Secret**
   (botão *Reset Secret* se precisar gerar).
3. Ainda em **OAuth2 → Redirects**, adicione exatamente:
   - Desenvolvimento local: `http://localhost:8787/api/auth/discord/callback`
   - Produção: `https://SEU-DOMINIO/api/auth/discord/callback`
4. Não é preciso bot nem intents: usamos só OAuth2 de usuário, com escopos
   mínimos — `identify` (nome/avatar) e, apenas se você restringir o acesso
   a um servidor, `guilds.members.read`.
5. (Opcional, recomendado p/ comunidade fechada) Pegue o **ID do servidor**:
   no Discord, ative *Configurações → Avançado → Modo de desenvolvedor*,
   clique com o botão direito no ícone do servidor → **Copiar ID do servidor**.
   Esse é o `DISCORD_GUILD_ID`. Do mesmo jeito, clique no seu perfil →
   **Copiar ID de usuário** para preencher `DISCORD_ADMIN_IDS` (bibliotecários
   que administram logados, sem token).

## Parte 2 — Conta Google do acervo (Drive universal)

Passo a passo detalhado em [`GOOGLE_DRIVE.md`](GOOGLE_DRIVE.md). Resumo:

1. No [Google Cloud Console](https://console.cloud.google.com/), com a conta
   que será o acervo, crie um projeto e ative a **Google Drive API**.
2. Configure a tela de consentimento (escopo `drive.readonly`).
3. Crie credencial **ID do cliente OAuth → Aplicativo da Web**, com redirect:
   - Local: `http://localhost:8787/api/drive/callback`
   - Produção: `https://SEU-DOMINIO/api/drive/callback`
4. Organize a pasta do acervo: subpastas viram categorias
   (`Romance/`, `Ficção Científica/`, …). Nomeie os PDFs de um jeito
   identificável — ver "Identificação dos livros" abaixo.

## Parte 3 — Variáveis de ambiente

Copie `.env.example` para `.env` (raiz ou `server/.env`) e preencha:

```env
FRONTEND_ORIGIN=http://localhost:5173,http://127.0.0.1:5173

DISCORD_CLIENT_ID=<client id>
DISCORD_CLIENT_SECRET=<client secret>
DISCORD_REDIRECT_URI=http://localhost:8787/api/auth/discord/callback
DISCORD_GUILD_ID=<id do servidor, ou vazio>
DISCORD_ADMIN_IDS=<seu id de usuário Discord>
SESSION_SECRET=<openssl rand -hex 32>

GOOGLE_CLIENT_ID=<id do cliente>
GOOGLE_CLIENT_SECRET=<chave secreta>
GOOGLE_REDIRECT_URI=http://localhost:8787/api/drive/callback
ADMIN_TOKEN=<openssl rand -hex 32>
```

Regras que evitam dor de cabeça:

- Redirect URIs precisam ser **idênticos** aos cadastrados (esquema, host,
  porta, caminho), senão Discord/Google recusam.
- `SESSION_SECRET` assina o cookie de sessão (mín. 32 caracteres).
- `REQUIRE_DISCORD_AUTH` (opcional): por padrão o acervo exige login quando
  o Discord está configurado. `false` deixa o catálogo público mesmo com
  login disponível; `true` força a exigência (sem credenciais, a tela mostra
  a pendência em vez de fingir acesso).
- Em produção (`NODE_ENV=production`) o cookie de sessão ganha `Secure`
  automaticamente. Se o site e o backend ficarem em domínios totalmente
  diferentes, defina `SESSION_COOKIE_SAMESITE=None` (exige HTTPS nos dois).

## Parte 4 — Subir e fazer o fluxo completo

```bash
npm install
npm run server:dev   # backend em http://127.0.0.1:8787
npm run dev          # site em http://localhost:5173 (outro terminal)
```

1. Abra o site → **Sala do bibliotecário** (`#/admin`) → cole o `ADMIN_TOKEN`
   (ou entre com Discord sendo um dos `DISCORD_ADMIN_IDS`).
2. **Conectar conta Google** → consentimento com a conta universal do acervo.
3. **Listar pastas** → escolha a pasta principal → **Sincronizar agora**.
4. Saia do admin, clique em **Entrar com Discord** → você volta logado e a
   estante já mostra os livros do Drive, identificados e em ordem alfabética.
5. Compartilhe o link com a comunidade: cada pessoa só clica em
   *Entrar com Discord*.

Verificação rápida sem navegador:

```bash
curl http://localhost:8787/api/auth/status     # configured/required/pendências
curl http://localhost:8787/api/drive/status    # estado do Drive universal
curl http://localhost:8787/api/catalog         # 401 sem login (quando exigido)
```

## Identificação dos livros

Na sincronização, título/autor/ano são extraídos nesta ordem de prioridade:

1. **Correção manual do bibliotecário** (admin → editar volume). Fica salva
   no servidor como *override* e **sobrevive às próximas sincronizações**.
2. **Metadados do Drive**: propriedades do arquivo (`title`/`author`/`year`
   ou `titulo`/`autor`/`ano`) e linhas na descrição do arquivo, ex.:
   `Autor: Machado de Assis`, `Título: Dom Casmurro`, `Ano: 1899`.
3. **Nome do arquivo**, nas convenções comuns:
   - `Autor - Título.pdf` e `Título - Autor.pdf` (heurística de nome de pessoa)
   - `Sobrenome, Nome - Título.pdf` / `Título - Sobrenome, Nome.pdf`
   - `Autor_-_Título_(1899).pdf`, `01 - Autor - Título [1899].pdf`
   - `Autor - Título - 1899.pdf`, `Título (Autor).pdf`, `Título por Autor.pdf`
   - Tags como `[ebook]` e numeração inicial são removidas; caixa alta é
     normalizada (`MACHADO DE ASSIS` → `Machado de Assis`).
   - Ambíguo (`A - B` com os dois lados parecendo nome): vale a convenção
     **Autor - Título**. Sem autor identificável: "Autor desconhecido".

**Ordem alfabética**: por título, collation pt-BR ignorando acentos/caixa e
o artigo inicial (*O Cortiço* ordena em C, *A Hora da Estrela* em H),
números em ordem natural (vol. 2 antes do vol. 10). Busca, filtro por
categoria e outras ordenações continuam disponíveis na interface.

## Sessões, dados e segurança

- Sessão Discord: cookie `httpOnly` assinado (HMAC com `SESSION_SECRET`),
  `SameSite=Lax`, `Secure` em produção, 30 dias. No banco fica só o **hash**
  do token de sessão. `state` anti-CSRF de uso único nos dois fluxos OAuth.
- SQLite em `server/data/bibliotheca.db` (Node 22.5+, `node:sqlite`, sem
  dependência nativa): usuários Discord, sessões, favoritos/progresso/
  marcadores por usuário e overrides do bibliotecário.
- Refresh token do Drive universal: só no servidor (`server/data/state.json`,
  permissões restritas), nunca enviado ao frontend. O stream do PDF só serve
  arquivos presentes no catálogo sincronizado e, com auth exigida, só para
  quem está logado.
- CORS restrito às origens de `FRONTEND_ORIGIN`, com `credentials`.

## Desenvolvimento sem app Discord (bypass rotulado)

Para testar sessão/catálogo protegido localmente sem criar o app:

```env
ALLOW_DEV_AUTH=true
REQUIRE_DISCORD_AUTH=true
```

A tela de entrada ganha o botão *"Entrar como usuário de desenvolvimento"*,
o usuário aparece rotulado como **(dev)** e o servidor avisa no log.
Com `NODE_ENV=production` o bypass é **ignorado** mesmo se a flag estiver
ligada. Nunca é o padrão.

## Limitações honestas

- **Instância única**: SQLite + JSON locais. Para várias instâncias, migrar
  para Postgres e guardar o refresh token criptografado (KMS).
- Tema visual ainda é por navegador (não compartilhado); uploads locais
  continuam locais. O que é compartilhado: acervo do Drive, identificação,
  overrides e a biblioteca pessoal de cada usuário Discord.
- Sincronização do Drive é manual (botão no admin), sem webhook/agendamento.
- Capas dos livros do Drive são procedurais (sem miniatura da 1ª página).
- App Google em modo *Teste* pode expirar o refresh token em ~7 dias;
  publique o app no Console para uso contínuo.
