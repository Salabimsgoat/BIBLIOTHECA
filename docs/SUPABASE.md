# BIBLIOTHECA no Supabase — passo a passo (Yuri)

Este é o caminho principal, sem hospedar backend próprio:

- **Supabase** = login Discord da comunidade + banco Postgres (catálogo,
  admins, favoritos/progresso/marcadores) + **Storage** (PDFs e capas no
  bucket privado `books`), tudo protegido por RLS.
- O **Cloudflare R2** era o plano de arquivos, mas exige cartão/PayPal para
  ativar (sem Pix), então saiu do caminho do site. Ficou documentado como
  legado/opcional para uma migração futura de armazenamento maior —
  ver [R2.md](R2.md).
- **GitHub Pages** = o site estático, como já está.
- O acervo **começa do zero**: nenhum livro de demonstração. Você upa os
  PDFs pelo painel admin quando tudo estiver ligado.

> Segredos nunca passam por chat nem pelo repositório. Você cola cada um
> direto no painel onde ele mora (Supabase, GitHub).

## 1. Criar o projeto no Supabase

1. Entre em <https://supabase.com> e crie uma conta/projeto (plano Free).
2. Escolha uma região perto do Brasil (ex.: South America / São Paulo, se
   aparecer) e guarde a senha do banco que você definir.
3. No projeto, anote em **Settings → API**:
   - **Project URL** (`https://SEU-PROJETO.supabase.co`)
   - **anon public key** (é pública por desenho; quem protege é o RLS)
   - A **service_role key** é secreta: não vai para o site nem para o repo
     (e o site nem precisa dela).

## 2. Rodar o SQL (tabelas + RLS)

1. No painel do Supabase, abra **SQL Editor → New query**.
2. Cole o conteúdo inteiro de [`supabase/schema.sql`](../supabase/schema.sql)
   e clique em **Run**. Ele cria `admins`, `books`, `favorites`,
   `reading_progress`, `bookmarks`, índices, a função `is_admin()`, todas
   as policies de RLS **e o bucket privado `books` do Storage** com as
   policies dele. **Nenhum livro é semeado** — a estante começa vazia.
   > Projeto que já rodou o schema antes do Storage existir: rode só
   > [`supabase/storage.sql`](../supabase/storage.sql) (idempotente) para
   > criar o bucket + policies.
   > Projeto criado antes dos GRANTs (upload recusado com
   > `permission denied for table books`): rode
   > [`supabase/migrations/20261220020000_grants.sql`](../supabase/migrations/20261220020000_grants.sql)
   > (idempotente) — sem grant, o papel `authenticated` nem chega ao RLS.
3. Insira o **seu Discord ID** como admin (nova query):

   ```sql
   insert into public.admins (discord_id, note)
   values ('SEU_DISCORD_ID_AQUI', 'Yuri — bibliotecário');
   ```

   Como pegar o ID: no Discord, **Configurações → Avançado → Modo
   desenvolvedor** (ligar) → botão direito no seu nome/avatar →
   **Copiar ID do usuário**. É esse ID que faz a sua conta Discord ser
   admin ao logar no site (painel de upload aparece só para você, e o
   banco recusa escrita de qualquer outra conta).

## 3. Ativar o login Discord no Supabase Auth

O app Discord **BIBLIOTHECA** já existe (Client ID `1584071782355435582`).

1. No Supabase: **Authentication → Providers → Discord** → ativar.
2. Cole o **Client ID** `1584071782355435582` e o **Client Secret** —
   copie o secret direto do
   [Discord Developer Portal](https://discord.com/developers/applications/1584071782355435582/oauth2)
   para esse campo do Supabase. Ele não passa por chat nem pelo repo.
3. No Discord Developer Portal, em **OAuth2 → Redirects**, adicione o
   callback do Supabase (o painel do provedor mostra o endereço exato):

   ```
   https://SEU-PROJETO.supabase.co/auth/v1/callback
   ```

   (Pode manter o redirect `localhost:8787` antigo; ele era do backend
   legado e não atrapalha.)
4. No Supabase: **Authentication → URL Configuration**:
   - **Site URL**: `https://salabimsgoat.github.io/BIBLIOTHECA/`
   - **Redirect URLs**: adicione
     `https://salabimsgoat.github.io/BIBLIOTHECA/**` e, para testar local,
     `http://localhost:5173/**`.

## 4. Ligar o site ao Supabase (variáveis do GitHub Actions)

No repositório `Salabimsgoat/BIBLIOTHECA`:
**Settings → Secrets and variables → Actions → Variables → New variable**:

| Variável | Valor |
| --- | --- |
| `VITE_SUPABASE_URL` | `https://SEU-PROJETO.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | a anon public key |

São variáveis (não secrets) porque URL + anon key são públicas; a
proteção real é o RLS. Depois de criar, rode o workflow de deploy de novo
(push ou **Actions → Deploy GitHub Pages → Run workflow**).

## 5. Testar de ponta a ponta

1. Abra <https://salabimsgoat.github.io/BIBLIOTHECA/> → **Entrar com
   Discord** → autorize. Você volta logado, com avatar/nome no topo.
2. Como o seu Discord ID está em `admins`, aparece o botão
   **Bibliotecário**. Nele: arraste PDFs e a identificação é automática —
   metadados do PDF + nome do arquivo montam uma busca na **Open Library**
   (sem chave); com match confiável, título, autor, ano, sinopse, ISBN,
   categoria sugerida e capa já vêm preenchidos, com o selo "Identificado
   via Open Library". Tudo continua editável: dá para escolher outro
   resultado da lista ou ignorar e voltar aos metadados do PDF. Sem match
   confiável (ou se a Open Library não responder), nada é inventado: ficam
   os dados do PDF/arquivo. A referência externa (work/edition key e ISBN)
   fica guardada no banco para enriquecimento futuro, sem a estante
   depender dela.
   **Capas:** o padrão é a capa extraída da 1ª página do PDF em boa
   resolução; se a Open Library tiver capa boa, ela vem pré-selecionada.
   Alternativas: buscar outra capa na internet (Open Library/Google
   Books), colar URL ou enviar imagem — a escolhida é sempre **importada
   para o Storage** pelo navegador, sem hotlink. Se o site da capa
   bloquear o download (CORS), a tela avisa e pede para enviar a imagem
   do computador. Se a extração do PDF falhar, capa procedural
   com aviso e opção de buscar na net. Confira e **Publicar no acervo**.
3. Saia e entre com outra conta Discord (ou peça para alguém da
   comunidade): ela vê os livros em ordem alfabética, lê o PDF, favorita
   e continua de onde parou — mas **não** vê o painel nem consegue upar
   (o banco recusa, não é só o botão escondido).
4. Se algo falhar, a mensagem na tela diz onde parou (login, RLS, bucket
   do Storage). Nada é simulado: sem configuração, o site mostra
   "configuração pendente" e a estante vazia.

## Limites do plano grátis (e o que acontece quando estourar)

- **Banco**: 500 MB de Postgres no Free — catálogo e biblioteca pessoal
  são texto leve; cabe muita coisa.
- **Arquivos**: PDFs e capas no Supabase Storage, **1 GB grátis** no
  Free (bucket privado `books`, até 50 MB por arquivo). Dá uma biblioteca
  boa — dezenas de PDFs comuns com capa. O egress (leitura) mensal do
  Free também é limitado; comunidade grande lendo muito pode encostar
  nele. Quando apertar, migrar os arquivos para um armazenamento maior
  (ex.: o R2 documentado em [R2.md](R2.md), que pede cartão) sem trocar
  banco/login: as chaves `storage_path`/`cover_path` continuam as mesmas.
- **Pausa por inatividade**: projetos Free pausam após ~1 semana sem uso;
  basta clicar em **Restore** no painel (os dados não somem). Uso regular
  da comunidade evita a pausa.
- **Auth**: usuários ativos mensais generosos no Free para uma comunidade.
- Se estourar de verdade: upgrade do Supabase (Pro), migrar os arquivos
  para um storage maior ou o Postgres; o site continua o mesmo.

## O que ficou legado

O backend Express + Google Drive (`server/`, `docs/DISCORD_E_DRIVE.md`,
`docs/GOOGLE_DRIVE.md`) continua no repositório como opção histórica, mas
**não é mais o caminho principal** e não precisa de hospedagem. O site
publicado usa Supabase (Auth + Postgres + Storage) quando as variáveis
acima estão definidas. O Worker/R2 (`worker/`, [R2.md](R2.md)) também é
legado/opcional, guardado para uma futura migração de armazenamento.
