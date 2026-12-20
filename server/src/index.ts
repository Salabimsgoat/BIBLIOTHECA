/**
 * BIBLIOTHECA — backend (Express + googleapis + SQLite).
 *
 * Arquitetura (fase 2):
 *  - UMA conta Google Drive "universal", conectada uma única vez pelo
 *    bibliotecário/admin, é o acervo compartilhado de todo o site.
 *    Usuários comuns nunca conectam Drive próprio nem veem tokens.
 *  - A comunidade entra com login Discord (OAuth2 oficial). Após o login,
 *    vê automaticamente o catálogo sincronizado desse Drive, já
 *    identificado (título/autor/categoria) e em ordem alfabética.
 *  - Favoritos/progresso/marcadores por usuário Discord no SQLite;
 *    correções manuais do bibliotecário (overrides) sobrevivem ao sync.
 *
 * Responsabilidades:
 *  - OAuth2 oficial do Google (escopo drive.readonly, offline + consent).
 *  - Guardar o refresh token SOMENTE no servidor (server/data/state.json,
 *    permissões 0600, gitignored). Tokens nunca são enviados ao frontend.
 *  - Listar pastas, selecionar a pasta publicada e sincronizar
 *    recursivamente os PDFs dela (subpastas viram categorias).
 *  - Servir o catálogo e o conteúdo dos PDFs sincronizados, para o
 *    leitor não precisar de nenhum token do Google.
 *
 * Autenticação:
 *  - Comunidade: Discord OAuth2 (scopes mínimos: identify; +
 *    guilds.members.read apenas se DISCORD_GUILD_ID restringir o acesso
 *    a um servidor). State anti-CSRF de uso único, sessão em cookie
 *    httpOnly assinado (SameSite=Lax; Secure em produção), hash do token
 *    no SQLite. Catálogo e stream de PDF exigem sessão quando a auth
 *    está configurada/exigida (REQUIRE_DISCORD_AUTH).
 *  - Admin/bibliotecário: header `x-admin-token` (ADMIN_TOKEN,
 *    timing-safe) OU sessão Discord cujo id esteja em DISCORD_ADMIN_IDS.
 *    Sem nenhum dos dois configurado, rotas admin retornam 503.
 *  - Bypass de dev (POST /api/auth/dev-login) só com ALLOW_DEV_AUTH=true
 *    explícito e fora de produção; usuário rotulado como dev.
 *  - Sem credenciais Discord/Google nada é simulado: status lista as
 *    pendências e as rotas dependentes retornam 503. Ver
 *    docs/DISCORD_E_DRIVE.md.
 *
 * Sem GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI nada é simulado:
 * /api/drive/status responde configured:false com as pendências e as
 * rotas que dependem do Google retornam 503 com mensagem clara.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable } from "node:stream";
import cors from "cors";
import dotenv from "dotenv";
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { google, type drive_v3 } from "googleapis";
import {
  authRequired,
  clearSessionCookieHeader,
  devAuthEnabled,
  discordAvatarUrl,
  discordConfigFromEnv,
  discordScopes,
  parseCookies,
  parseIdList,
  sanitizeUserLibrary,
  SESSION_COOKIE,
  sessionCookieHeader,
  signSessionToken,
  verifySessionCookie,
  type CookieOptions,
} from "./auth.js";
import { BibliothecaDb, type BookOverride, type DiscordUser } from "./db.js";
import { compareAlphabetical } from "./identify.js";
import {
  buildCatalog,
  diffCatalog,
  escapeDriveQueryValue,
  FOLDER_MIME_TYPE,
  PDF_MIME_TYPE,
  type CatalogBook,
  type DrivePdfInput,
} from "./catalog.js";

// ---------------------------------------------------------------------------
// Configuração / ambiente
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url)); // server/src (tsx) ou server/dist (tsc)
const serverDir = path.resolve(here, "..");
const repoRoot = path.resolve(serverDir, "..");

// server/.env tem precedência sobre o .env da raiz (dotenv não sobrescreve
// variáveis já definidas). Variáveis reais do ambiente têm precedência total.
dotenv.config({ path: path.join(serverDir, ".env"), quiet: true });
dotenv.config({ path: path.join(repoRoot, ".env"), quiet: true });

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
const FRONTEND_ORIGINS = (process.env.FRONTEND_ORIGIN ?? "http://localhost:5173,http://127.0.0.1:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(serverDir, "data");

const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

function googleConfig(): { config: GoogleConfig | null; missing: string[] } {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim();
  const missing: string[] = [];
  if (!clientId) missing.push("GOOGLE_CLIENT_ID");
  if (!clientSecret) missing.push("GOOGLE_CLIENT_SECRET");
  if (!redirectUri) missing.push("GOOGLE_REDIRECT_URI");
  if (missing.length > 0) return { config: null, missing };
  return {
    config: {
      clientId: clientId as string,
      clientSecret: clientSecret as string,
      redirectUri: redirectUri as string,
    },
    missing,
  };
}

function adminToken(): string | null {
  const token = process.env.ADMIN_TOKEN?.trim();
  return token ? token : null;
}

const db = new BibliothecaDb(DATA_DIR);

function discordAdminIds(): Set<string> {
  return parseIdList(process.env.DISCORD_ADMIN_IDS);
}

function sessionSecret(): string | null {
  const secret = process.env.SESSION_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

function isAuthRequired(): boolean {
  return authRequired(process.env, discordConfigFromEnv(process.env).config !== null);
}

function cookieOptions(): CookieOptions {
  const sameSiteRaw = process.env.SESSION_COOKIE_SAMESITE?.trim().toLowerCase();
  const sameSite = sameSiteRaw === "none" ? "None" : sameSiteRaw === "strict" ? "Strict" : "Lax";
  const secureFlag = process.env.SESSION_COOKIE_SECURE?.trim().toLowerCase();
  const secure =
    secureFlag === "true" ||
    (secureFlag !== "false" && process.env.NODE_ENV?.trim().toLowerCase() === "production");
  return { secure, sameSite, maxAgeSeconds: 30 * 24 * 60 * 60 };
}

function frontendUrl(pathAndQuery = "/"): string {
  const base = (FRONTEND_ORIGINS[0] ?? "http://localhost:5173").replace(/\/$/, "");
  return `${base}${pathAndQuery}`;
}

/** Usuário da sessão Discord (cookie httpOnly), ou null. */
function currentUser(req: Request): DiscordUser | null {
  const cookies = parseCookies(req.header("cookie"));
  const token = verifySessionCookie(cookies[SESSION_COOKIE], sessionSecret());
  return db.userForSessionToken(token ?? undefined);
}

function isAdminRequest(req: Request): boolean {
  const expected = adminToken();
  const provided = req.header("x-admin-token") ?? "";
  if (expected && provided) {
    const digest = (value: string) => createHash("sha256").update(value).digest();
    if (timingSafeEqual(digest(provided), digest(expected))) return true;
  }
  const user = currentUser(req);
  return Boolean(user && discordAdminIds().has(user.discordId));
}

function publicUser(user: DiscordUser) {
  return {
    discordId: user.discordId,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    isDev: user.isDev,
    isAdmin: discordAdminIds().has(user.discordId),
  };
}

function setSessionCookie(res: Response, discordId: string): void {
  const { token } = db.createSession(discordId);
  const secret = sessionSecret();
  const value = secret ? signSessionToken(token, secret) : token;
  res.setHeader("Set-Cookie", sessionCookieHeader(value, cookieOptions()));
}

// ---------------------------------------------------------------------------
// Persistência local (JSON em server/data/, escrita atômica, 0600)
// ---------------------------------------------------------------------------

interface SelectedFolder {
  id: string;
  name: string;
}

interface ServerState {
  /** Refresh token do Google. NUNCA expor via API. */
  refreshToken?: string;
  connectedAt?: string;
  account?: { displayName?: string; emailAddress?: string };
  selectedFolder?: SelectedFolder;
  lastSyncAt?: string;
}

interface CatalogFile {
  updatedAt: string | null;
  folder: SelectedFolder | null;
  books: CatalogBook[];
}

interface LogEntry {
  at: string;
  level: "info" | "warn" | "error";
  event: string;
  message: string;
  details?: Record<string, unknown>;
}

const STATE_FILE = path.join(DATA_DIR, "state.json");
const CATALOG_FILE = path.join(DATA_DIR, "catalog.json");
const LOGS_FILE = path.join(DATA_DIR, "logs.json");
const MAX_LOG_ENTRIES = 500;

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(file, "utf8");
    return JSON.parse(raw) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    // JSON corrompido: não sobrescrever silenciosamente um state.json que
    // pode conter o refresh token — falhar alto para o operador olhar.
    throw new Error(
      `Arquivo de estado ilegível (${path.basename(file)}): ${(err as Error).message}. ` +
        "Verifique/corrija o arquivo ou apague-o para recomeçar (isso desconecta o Drive).",
    );
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, file);
  // rename preserva o modo do tmp (0600); chmod é cinto-e-suspensório
  // (em sistemas sem POSIX pode falhar — nesse caso, ignorar).
  await fs.chmod(file, 0o600).catch(() => undefined);
}

const readState = () => readJson<ServerState>(STATE_FILE, {});
const writeState = (state: ServerState) => writeJsonAtomic(STATE_FILE, state);
const readCatalog = () =>
  readJson<CatalogFile>(CATALOG_FILE, { updatedAt: null, folder: null, books: [] });
const writeCatalog = (catalog: CatalogFile) => writeJsonAtomic(CATALOG_FILE, catalog);

async function appendLog(entry: Omit<LogEntry, "at">): Promise<void> {
  try {
    const logs = await readJson<LogEntry[]>(LOGS_FILE, []);
    logs.push({ at: new Date().toISOString(), ...entry });
    await writeJsonAtomic(LOGS_FILE, logs.slice(-MAX_LOG_ENTRIES));
  } catch (err) {
    // Log nunca deve derrubar a operação principal.
    console.error("[bibliotheca] falha ao gravar log:", (err as Error).message);
  }
}

// ---------------------------------------------------------------------------
// Cliente Google (OAuth2 + Drive v3)
// ---------------------------------------------------------------------------

function createOAuthClient(config: GoogleConfig, refreshToken?: string) {
  const client = new google.auth.OAuth2(
    config.clientId,
    config.clientSecret,
    config.redirectUri,
  );
  if (refreshToken) client.setCredentials({ refresh_token: refreshToken });
  return client;
}

async function createDriveClient(config: GoogleConfig): Promise<drive_v3.Drive> {
  const state = await readState();
  if (!state.refreshToken) {
    throw new HttpError(
      409,
      "drive_not_connected",
      "Google Drive ainda não conectado. Gere a URL em GET /api/drive/auth-url e conclua o consentimento.",
    );
  }
  return google.drive({
    version: "v3",
    auth: createOAuthClient(config, state.refreshToken),
  });
}

// ---------------------------------------------------------------------------
// Erros e middlewares
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

type AsyncHandler = (req: Request, res: Response) => Promise<void>;
const wrap =
  (handler: AsyncHandler): RequestHandler =>
  (req, res, next) => {
    handler(req, res).catch(next);
  };

/**
 * Rotas administrativas: ADMIN_TOKEN (header x-admin-token) ou sessão
 * Discord de um id em DISCORD_ADMIN_IDS. Sem nenhum configurado -> 503.
 */
const requireAdmin: RequestHandler = (req, res, next) => {
  if (!adminToken() && discordAdminIds().size === 0) {
    res.status(503).json({
      error: "admin_not_configured",
      message:
        "Administração não configurada: defina ADMIN_TOKEN e/ou DISCORD_ADMIN_IDS no .env " +
        "(ver docs/DISCORD_E_DRIVE.md).",
    });
    return;
  }
  if (!isAdminRequest(req)) {
    res.status(401).json({
      error: "unauthorized",
      message: "Requer header x-admin-token válido ou login Discord de administrador.",
    });
    return;
  }
  next();
};

/**
 * Catálogo/stream do Drive universal: exigem login Discord quando a auth
 * está configurada/exigida. Admin também passa (bibliotecário testando).
 */
const requireCatalogAccess: RequestHandler = (req, res, next) => {
  if (!isAuthRequired()) return next();
  if (currentUser(req) || isAdminRequest(req)) return next();
  const { config, missing } = discordConfigFromEnv(process.env);
  const canLogin = Boolean(config) || devAuthEnabled(process.env);
  res.status(canLogin ? 401 : 503).json({
    error: canLogin ? "login_required" : "discord_not_configured",
    message: canLogin
      ? "Entre com Discord para ver o acervo da comunidade."
      : `Login Discord exigido, mas não configurado (faltam: ${missing.join(", ")}). ` +
        "Ver docs/DISCORD_E_DRIVE.md — nada é simulado.",
    ...(canLogin ? {} : { missing }),
  });
};

const requireSession: RequestHandler = (req, res, next) => {
  if (currentUser(req)) return next();
  res.status(401).json({
    error: "login_required",
    message: "Entre com Discord para usar este recurso.",
  });
};

/** Rotas que dependem das credenciais do Google: 503 claro sem elas. */
const requireGoogleConfig: RequestHandler = (_req, res, next) => {
  const { config, missing } = googleConfig();
  if (!config) {
    res.status(503).json({
      error: "google_not_configured",
      message:
        `Credenciais do Google ausentes (${missing.join(", ")}). ` +
        "Nada é simulado: configure o .env conforme docs/GOOGLE_DRIVE.md.",
      missing,
    });
    return;
  }
  next();
};

function mustConfig(): GoogleConfig {
  const { config, missing } = googleConfig();
  if (!config) {
    throw new HttpError(
      503,
      "google_not_configured",
      `Credenciais do Google ausentes (${missing.join(", ")}). Ver docs/GOOGLE_DRIVE.md.`,
    );
  }
  return config;
}

// Nonces anti-CSRF do fluxo OAuth (uso único, 10 min, só em memória:
// se o servidor reiniciar no meio do fluxo, basta gerar outra URL).
const pendingOAuthStates = new Map<string, number>();
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function issueOAuthState(): string {
  const now = Date.now();
  for (const [state, expiresAt] of pendingOAuthStates) {
    if (expiresAt <= now) pendingOAuthStates.delete(state);
  }
  const state = randomBytes(32).toString("hex");
  pendingOAuthStates.set(state, now + OAUTH_STATE_TTL_MS);
  return state;
}

function consumeOAuthState(state: string | undefined): boolean {
  if (!state) return false;
  const expiresAt = pendingOAuthStates.get(state);
  pendingOAuthStates.delete(state);
  return expiresAt !== undefined && expiresAt > Date.now();
}

// ---------------------------------------------------------------------------
// Sincronização recursiva
// ---------------------------------------------------------------------------

const FILE_FIELDS =
  "nextPageToken, files(id, name, mimeType, size, modifiedTime, md5Checksum, webViewLink, parents, description, properties, appProperties)";

/** Lista todos os filhos diretos de uma pasta, seguindo a paginação. */
async function listChildren(
  drive: drive_v3.Drive,
  folderId: string,
): Promise<drive_v3.Schema$File[]> {
  const files: drive_v3.Schema$File[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await drive.files.list({
      q: `'${escapeDriveQueryValue(folderId)}' in parents and trashed = false`,
      fields: FILE_FIELDS,
      pageSize: 1000,
      pageToken,
      spaces: "drive",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    files.push(...(data.files ?? []));
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);
  return files;
}

/**
 * Percorre a pasta selecionada recursivamente (BFS). Subpastas viram o
 * caminho de categoria; só PDFs (application/pdf) entram no catálogo.
 * Atalhos do Drive e Google Docs/Sheets são ignorados (não são PDFs).
 */
async function collectPdfs(
  drive: drive_v3.Drive,
  rootFolderId: string,
): Promise<{ pdfs: DrivePdfInput[]; foldersVisited: number }> {
  const pdfs: DrivePdfInput[] = [];
  const visited = new Set<string>([rootFolderId]);
  const queue: Array<{ id: string; categoryPath: string[] }> = [
    { id: rootFolderId, categoryPath: [] },
  ];

  while (queue.length > 0) {
    const current = queue.shift() as { id: string; categoryPath: string[] };
    const children = await listChildren(drive, current.id);
    for (const child of children) {
      if (!child.id || !child.name) continue;
      if (child.mimeType === FOLDER_MIME_TYPE) {
        if (visited.has(child.id)) continue; // proteção contra ciclos
        visited.add(child.id);
        queue.push({
          id: child.id,
          categoryPath: [...current.categoryPath, child.name],
        });
      } else if (child.mimeType === PDF_MIME_TYPE) {
        pdfs.push({
          id: child.id,
          name: child.name,
          size: child.size ?? null,
          modifiedTime: child.modifiedTime ?? null,
          md5Checksum: child.md5Checksum ?? null,
          webViewLink: child.webViewLink ?? null,
          categoryPath: current.categoryPath,
          description: child.description ?? null,
          properties: child.properties ?? null,
          appProperties: child.appProperties ?? null,
        });
      }
    }
  }
  return { pdfs, foldersVisited: visited.size };
}

let syncInProgress = false;

// ---------------------------------------------------------------------------
// App e rotas
// ---------------------------------------------------------------------------

const app = express();
app.disable("x-powered-by");
// CORS restrito às origens de FRONTEND_ORIGIN (lista separada por vírgula).
// CORS restrito + credentials: o cookie de sessão Discord precisa viajar
// nas chamadas do frontend (fetch com credentials: "include").
app.use(cors({ origin: FRONTEND_ORIGINS, credentials: true }));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "bibliotheca-server", time: new Date().toISOString() });
});


/* ------------------------------------------------------------------ */
/* Login Discord da comunidade                                         */
/* ------------------------------------------------------------------ */

function authStatusPayload() {
  const { config, missing } = discordConfigFromEnv(process.env);
  return {
    configured: Boolean(config),
    missing,
    required: isAuthRequired(),
    guildRestricted: Boolean(config?.guildId ?? process.env.DISCORD_GUILD_ID?.trim()),
    devAuthEnabled: devAuthEnabled(process.env),
    adminConfigured: Boolean(adminToken()) || discordAdminIds().size > 0,
  };
}

/** Estado público da autenticação (sem segredos) p/ a tela de entrada. */
app.get("/api/auth/status", (_req, res) => {
  res.json(authStatusPayload());
});

/** Quem está logado (sessão Discord) ou 401. */
app.get("/api/auth/me", (req, res) => {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({
      error: "login_required",
      message: "Nenhuma sessão Discord ativa.",
      ...authStatusPayload(),
    });
    return;
  }
  res.json({ user: publicUser(user), ...authStatusPayload() });
});

/** Inicia o OAuth2 do Discord (redirect do navegador). */
app.get("/api/auth/discord", (req, res) => {
  const { config, missing } = discordConfigFromEnv(process.env);
  if (!config) {
    res.status(503).json({
      error: "discord_not_configured",
      message:
        `Login Discord não configurado (faltam: ${missing.join(", ")}). ` +
        "Passo a passo em docs/DISCORD_E_DRIVE.md — nenhum login é simulado.",
      missing,
    });
    return;
  }
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", discordScopes(config.guildId));
  url.searchParams.set("state", issueOAuthState());
  void req;
  res.redirect(302, url.toString());
});

/**
 * Callback do Discord: troca o code, busca o usuário (e, se houver
 * DISCORD_GUILD_ID, confirma que é membro do servidor), cria a sessão
 * httpOnly e volta para o site — onde o acervo do Drive universal já
 * aparece identificado e em ordem alfabética.
 */
app.get(
  "/api/auth/discord/callback",
  wrap(async (req, res) => {
    const { config, missing } = discordConfigFromEnv(process.env);
    if (!config) {
      res.status(503).json({
        error: "discord_not_configured",
        message: `Login Discord não configurado (faltam: ${missing.join(", ")}).`,
        missing,
      });
      return;
    }
    const code = typeof req.query.code === "string" ? req.query.code : undefined;
    const stateParam = typeof req.query.state === "string" ? req.query.state : undefined;
    if (typeof req.query.error === "string") {
      res.redirect(302, frontendUrl("/?auth=denied"));
      return;
    }
    if (!consumeOAuthState(stateParam) || !code) {
      res.redirect(302, frontendUrl("/?auth=invalid-state"));
      return;
    }

    const tokenRes = await fetch("https://discord.com/api/v10/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: config.redirectUri,
      }),
    });
    if (!tokenRes.ok) {
      await appendLog({
        level: "warn",
        event: "auth.discord.token_failed",
        message: `Discord recusou a troca do code (HTTP ${tokenRes.status}).`,
      });
      res.redirect(302, frontendUrl("/?auth=failed"));
      return;
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      res.redirect(302, frontendUrl("/?auth=failed"));
      return;
    }
    const authHeaders = { Authorization: `Bearer ${tokenData.access_token}` };

    const meRes = await fetch("https://discord.com/api/v10/users/@me", {
      headers: authHeaders,
    });
    if (!meRes.ok) {
      res.redirect(302, frontendUrl("/?auth=failed"));
      return;
    }
    const me = (await meRes.json()) as {
      id: string;
      username: string;
      global_name?: string | null;
      avatar?: string | null;
    };

    if (config.guildId) {
      const memberRes = await fetch(
        `https://discord.com/api/v10/users/@me/guilds/${encodeURIComponent(config.guildId)}/member`,
        { headers: authHeaders },
      );
      if (!memberRes.ok) {
        await appendLog({
          level: "warn",
          event: "auth.discord.not_member",
          message: `Login recusado: ${me.username} não é membro do servidor configurado.`,
        });
        res.redirect(302, frontendUrl("/?auth=not-member"));
        return;
      }
    }

    const user = db.upsertUser({
      discordId: me.id,
      username: me.username,
      displayName: me.global_name?.trim() || me.username,
      avatarUrl: discordAvatarUrl(me.id, me.avatar),
    });
    setSessionCookie(res, user.discordId);
    await appendLog({
      level: "info",
      event: "auth.discord.login",
      message: `Login Discord: ${user.displayName} (@${user.username}).`,
    });
    res.redirect(302, frontendUrl("/?auth=ok"));
  }),
);

/**
 * Bypass SOMENTE de desenvolvimento: exige ALLOW_DEV_AUTH=true explícito
 * e NODE_ENV != production. Cria um usuário rotulado "dev" para testar
 * sessão/catálogo protegido sem app Discord. Nunca ativo por padrão.
 */
app.post("/api/auth/dev-login", (req, res) => {
  if (!devAuthEnabled(process.env)) {
    res.status(404).json({
      error: "not_found",
      message:
        "Login de desenvolvimento desabilitado. Ele só existe com ALLOW_DEV_AUTH=true " +
        "explícito fora de produção (ver docs/DISCORD_E_DRIVE.md).",
    });
    return;
  }
  const name =
    typeof req.body?.name === "string" && req.body.name.trim()
      ? req.body.name.trim().slice(0, 60)
      : "Leitor Dev";
  const user = db.upsertUser({
    discordId: `dev:${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    username: "dev",
    displayName: `${name} (dev)`,
    avatarUrl: null,
    isDev: true,
  });
  setSessionCookie(res, user.discordId);
  res.json({ user: publicUser(user), devAuth: true });
});

app.post("/api/auth/logout", (req, res) => {
  const cookies = parseCookies(req.header("cookie"));
  const token = verifySessionCookie(cookies[SESSION_COOKIE], sessionSecret());
  db.deleteSession(token ?? undefined);
  res.setHeader("Set-Cookie", clearSessionCookieHeader(cookieOptions()));
  res.json({ ok: true });
});

/* Biblioteca pessoal do usuário Discord (favoritos/progresso/marcadores). */
app.get("/api/me/library", requireSession, (req, res) => {
  const user = currentUser(req) as DiscordUser;
  res.json(db.getUserLibrary(user.discordId));
});

app.put("/api/me/library", requireSession, (req, res) => {
  const user = currentUser(req) as DiscordUser;
  const library = sanitizeUserLibrary(req.body);
  if (!library) {
    res.status(400).json({ error: "invalid_library", message: "Payload inválido." });
    return;
  }
  db.saveUserLibrary(user.discordId, library);
  res.json({ ok: true, library });
});

/* Usuários conhecidos (admin): quem já entrou com Discord. */
app.get("/api/admin/users", requireAdmin, (_req, res) => {
  res.json({ users: db.listUsers().map(publicUser) });
});

/**
 * Correção manual do bibliotecário sobre um livro do Drive universal.
 * Fica no SQLite como override e sobrevive às próximas sincronizações;
 * o catálogo atual é atualizado na hora.
 */
app.put(
  "/api/admin/books/:driveId/override",
  requireAdmin,
  wrap(async (req, res) => {
    const driveId = req.params.driveId as string;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (key: string) =>
      typeof body[key] === "string" && (body[key] as string).trim()
        ? (body[key] as string).trim().slice(0, 500)
        : undefined;
    const year =
      typeof body.year === "number" && Number.isFinite(body.year)
        ? Math.floor(body.year)
        : undefined;
    const user = currentUser(req);
    const override: BookOverride = {
      driveId,
      title: str("title"),
      author: str("author"),
      category: str("category"),
      year,
      description: str("description"),
      coverImage:
        typeof body.coverImage === "string" && body.coverImage.trim()
          ? body.coverImage.trim().slice(0, 2000)
          : body.coverImage === null
            ? null
            : undefined,
      updatedAt: new Date().toISOString(),
      updatedBy: user ? `discord:${user.discordId}` : "admin-token",
    };
    db.saveOverride(override);

    const catalog = await readCatalog();
    const books = catalog.books.map((book) =>
      book.driveId === driveId
        ? {
            ...book,
            title: override.title ?? book.title,
            author: override.author ?? book.author,
            category: override.category ?? book.category,
            ...(override.year !== undefined ? { year: override.year } : {}),
            ...(override.description ? { description: override.description } : {}),
            ...(override.coverImage !== undefined
              ? { coverImage: override.coverImage }
              : {}),
            identification: "override",
          }
        : book,
    );
    await writeCatalog({ ...catalog, books });
    await appendLog({
      level: "info",
      event: "catalog.override",
      message: `Correção manual aplicada ao livro ${driveId} (${override.updatedBy}).`,
    });
    res.json({ ok: true, override });
  }),
);

app.delete(
  "/api/admin/books/:driveId/override",
  requireAdmin,
  wrap(async (req, res) => {
    const removed = db.deleteOverride(req.params.driveId as string);
    res.json({
      ok: true,
      removed,
      note: "A identificação automática volta na próxima sincronização do Drive.",
    });
  }),
);

/** Status público (sem segredos): o frontend usa para mostrar pendências. */
app.get(
  "/api/drive/status",
  wrap(async (_req, res) => {
    const { config, missing } = googleConfig();
    const state = await readState();
    const catalog = await readCatalog();
    const pending: string[] = [];
    if (!config) {
      pending.push(
        `Configurar ${missing.join(", ")} no .env (passo a passo em docs/GOOGLE_DRIVE.md).`,
      );
    }
    if (!adminToken() && discordAdminIds().size === 0) {
      pending.push(
        "Configurar ADMIN_TOKEN e/ou DISCORD_ADMIN_IDS no .env; sem isso as rotas administrativas retornam 503.",
      );
    }
    if (config && !state.refreshToken) {
      pending.push("Conectar a conta Google universal do acervo (uma única vez, pelo bibliotecário).");
    }
    if (config && state.refreshToken && !state.selectedFolder) {
      pending.push("Selecionar a pasta publicada (POST /api/drive/folder).");
    }
    if (state.selectedFolder && !state.lastSyncAt) {
      pending.push("Executar a primeira sincronização (POST /api/drive/sync).");
    }
    res.json({
      configured: Boolean(config),
      missing,
      adminConfigured: Boolean(adminToken()) || discordAdminIds().size > 0,
      connected: Boolean(state.refreshToken),
      account: state.refreshToken ? (state.account ?? null) : null,
      selectedFolder: state.selectedFolder ?? null,
      lastSyncAt: state.lastSyncAt ?? null,
      bookCount: catalog.books.length,
      pending,
    });
  }),
);

/** Gera a URL de consentimento OAuth (admin). O state é anti-CSRF. */
app.get("/api/drive/auth-url", requireAdmin, requireGoogleConfig, (_req, res) => {
  const client = createOAuthClient(mustConfig());
  const url = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent", // garante refresh_token mesmo em reconexões
    scope: [DRIVE_READONLY_SCOPE],
    state: issueOAuthState(),
  });
  res.json({ url, expiresInSeconds: OAUTH_STATE_TTL_MS / 1000 });
});

/**
 * Callback do Google (redirect do navegador, por isso sem x-admin-token:
 * a proteção é o `state` de uso único emitido na rota admin acima).
 * Troca o code por tokens e guarda APENAS o refresh token no servidor.
 */
app.get(
  "/api/drive/callback",
  requireGoogleConfig,
  wrap(async (req, res) => {
    const config = mustConfig();
    const code = typeof req.query.code === "string" ? req.query.code : undefined;
    const stateParam =
      typeof req.query.state === "string" ? req.query.state : undefined;
    const oauthError =
      typeof req.query.error === "string" ? req.query.error : undefined;

    if (oauthError) {
      await appendLog({
        level: "warn",
        event: "drive.callback.error",
        message: `Consentimento negado/erro do Google: ${oauthError}`,
      });
      res.status(400).json({
        error: "oauth_error",
        message: `O Google retornou um erro no consentimento: ${oauthError}`,
      });
      return;
    }
    if (!consumeOAuthState(stateParam)) {
      res.status(400).json({
        error: "invalid_state",
        message:
          "Parâmetro state inválido ou expirado. Gere uma nova URL em GET /api/drive/auth-url e tente de novo.",
      });
      return;
    }
    if (!code) {
      res.status(400).json({
        error: "missing_code",
        message: "Parâmetro code ausente no callback do Google.",
      });
      return;
    }

    const client = createOAuthClient(config);
    const { tokens } = await client.getToken(code);
    const previous = await readState();
    const refreshToken = tokens.refresh_token ?? previous.refreshToken;
    if (!refreshToken) {
      // Com prompt=consent o Google emite refresh_token; se não veio e não
      // havia um guardado, não temos como sincronizar depois — falhar alto.
      throw new HttpError(
        502,
        "no_refresh_token",
        "O Google não emitiu refresh_token. Revogue o acesso do app em myaccount.google.com/permissions e conecte novamente.",
      );
    }
    client.setCredentials({ refresh_token: refreshToken });

    // Identidade da conta é opcional (só para exibição no status).
    let account: ServerState["account"];
    try {
      const drive = google.drive({ version: "v3", auth: client });
      const { data } = await drive.about.get({
        fields: "user(displayName, emailAddress)",
      });
      account = {
        displayName: data.user?.displayName ?? undefined,
        emailAddress: data.user?.emailAddress ?? undefined,
      };
    } catch {
      account = previous.account;
    }

    await writeState({
      ...previous,
      refreshToken,
      connectedAt: new Date().toISOString(),
      account,
    });
    await appendLog({
      level: "info",
      event: "drive.connected",
      message: "Conta Google conectada (refresh token guardado só no servidor).",
      details: account?.emailAddress ? { account: account.emailAddress } : undefined,
    });

    const redirectTo =
      process.env.POST_AUTH_REDIRECT_URL?.trim() ||
      `${FRONTEND_ORIGINS[0] ?? "http://localhost:5173"}/?drive=connected`;
    res.redirect(302, redirectTo);
  }),
);

/** Lista subpastas para o seletor (admin). ?parentId= (padrão: raiz) e ?q= busca por nome. */
app.get(
  "/api/drive/folders",
  requireAdmin,
  requireGoogleConfig,
  wrap(async (req, res) => {
    const drive = await createDriveClient(mustConfig());
    const parentId =
      typeof req.query.parentId === "string" && req.query.parentId
        ? req.query.parentId
        : "root";
    const search = typeof req.query.q === "string" ? req.query.q.trim() : "";

    const clauses = [
      `mimeType = '${FOLDER_MIME_TYPE}'`,
      "trashed = false",
      search
        ? `name contains '${escapeDriveQueryValue(search)}'`
        : `'${escapeDriveQueryValue(parentId)}' in parents`,
    ];
    const folders: Array<{ id: string; name: string; modifiedTime: string | null }> = [];
    let pageToken: string | undefined;
    do {
      const { data } = await drive.files.list({
        q: clauses.join(" and "),
        fields: "nextPageToken, files(id, name, modifiedTime)",
        orderBy: "name",
        pageSize: 1000,
        pageToken,
        spaces: "drive",
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      for (const file of data.files ?? []) {
        if (file.id && file.name) {
          folders.push({
            id: file.id,
            name: file.name,
            modifiedTime: file.modifiedTime ?? null,
          });
        }
      }
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);

    res.json({ parentId: search ? null : parentId, folders });
  }),
);

/** Seleciona a pasta publicada (admin). Trocar de pasta limpa o catálogo antigo. */
app.post(
  "/api/drive/folder",
  requireAdmin,
  requireGoogleConfig,
  wrap(async (req, res) => {
    const folderId =
      typeof req.body?.folderId === "string"
        ? req.body.folderId
        : typeof req.body?.id === "string"
          ? req.body.id
          : "";
    if (!folderId) {
      throw new HttpError(400, "missing_folder_id", "Envie { \"folderId\": \"...\" }.");
    }
    const drive = await createDriveClient(mustConfig());
    let folder: drive_v3.Schema$File;
    try {
      const { data } = await drive.files.get({
        fileId: folderId,
        fields: "id, name, mimeType, trashed",
        supportsAllDrives: true,
      });
      folder = data;
    } catch {
      throw new HttpError(
        404,
        "folder_not_found",
        "Pasta não encontrada ou sem acesso para a conta conectada.",
      );
    }
    if (folder.mimeType !== FOLDER_MIME_TYPE || folder.trashed || !folder.id || !folder.name) {
      throw new HttpError(400, "not_a_folder", "O id informado não é uma pasta ativa do Drive.");
    }

    const state = await readState();
    const changed = state.selectedFolder?.id !== folder.id;
    const selectedFolder: SelectedFolder = { id: folder.id, name: folder.name };
    await writeState({ ...state, selectedFolder, lastSyncAt: changed ? undefined : state.lastSyncAt });
    if (changed) {
      // Livros da pasta anterior deixam de ser publicados imediatamente.
      await writeCatalog({ updatedAt: null, folder: selectedFolder, books: [] });
    }
    await appendLog({
      level: "info",
      event: "drive.folder.selected",
      message: `Pasta publicada selecionada: ${folder.name}`,
      details: { folderId: folder.id, catalogCleared: changed },
    });
    res.json({ ok: true, selectedFolder, catalogCleared: changed });
  }),
);

/** Sincroniza os PDFs da pasta selecionada (admin). */
app.post(
  "/api/drive/sync",
  requireAdmin,
  requireGoogleConfig,
  wrap(async (_req, res) => {
    if (syncInProgress) {
      throw new HttpError(409, "sync_in_progress", "Já existe uma sincronização em andamento.");
    }
    const state = await readState();
    if (!state.selectedFolder) {
      throw new HttpError(
        409,
        "no_folder_selected",
        "Nenhuma pasta selecionada. Use POST /api/drive/folder antes de sincronizar.",
      );
    }
    const drive = await createDriveClient(mustConfig());
    syncInProgress = true;
    try {
      const { pdfs, foldersVisited } = await collectPdfs(drive, state.selectedFolder.id);
      const now = new Date().toISOString();
      const previous = await readCatalog();
      const books = buildCatalog(pdfs, previous.books, now, db.getOverrides());
      const diff = diffCatalog(previous.books, books);
      await writeCatalog({ updatedAt: now, folder: state.selectedFolder, books });
      await writeState({ ...(await readState()), lastSyncAt: now });

      const summarize = (list: CatalogBook[]) =>
        list.map((b) => ({ driveId: b.driveId, name: b.name, category: b.category }));
      const counts = {
        total: books.length,
        added: diff.added.length,
        updated: diff.updated.length,
        removed: diff.removed.length,
        unchanged: diff.unchanged.length,
      };
      await appendLog({
        level: "info",
        event: "drive.sync",
        message: `Sincronização concluída: ${counts.total} livro(s), +${counts.added} novo(s), ${counts.updated} alterado(s), -${counts.removed} removido(s).`,
        details: { ...counts, foldersVisited },
      });
      res.json({
        ok: true,
        syncedAt: now,
        folder: state.selectedFolder,
        foldersVisited,
        counts,
        added: summarize(diff.added),
        updated: summarize(diff.updated),
        removed: summarize(diff.removed),
      });
    } catch (err) {
      await appendLog({
        level: "error",
        event: "drive.sync.failed",
        message: `Falha na sincronização: ${(err as Error).message}`,
      });
      throw err instanceof HttpError
        ? err
        : new HttpError(502, "drive_api_error", `Erro da Drive API: ${(err as Error).message}`);
    } finally {
      syncInProgress = false;
    }
  }),
);

/**
 * Catálogo do Drive universal, em ordem alfabética de título.
 * Com login Discord configurado/exigido, só para membros logados.
 */
app.get(
  "/api/catalog",
  requireCatalogAccess,
  wrap(async (_req, res) => {
    const catalog = await readCatalog();
    res.json({
      updatedAt: catalog.updatedAt,
      folder: catalog.folder,
      count: catalog.books.length,
      order: "alphabetical-title",
      books: [...catalog.books].sort(
        (a, b) =>
          compareAlphabetical(a.title, b.title) || compareAlphabetical(a.author, b.author),
      ),
    });
  }),
);

/**
 * Conteúdo do PDF via backend, para o leitor não precisar de token.
 * Só serve arquivos presentes no catálogo sincronizado — qualquer outro
 * arquivo da conta (fora da pasta publicada) retorna 404, mesmo que o
 * id exista no Drive. Suporta Range (pdf.js busca em partes).
 */
app.get(
  "/api/books/:driveId/content",
  requireCatalogAccess,
  requireGoogleConfig,
  wrap(async (req, res) => {
    const catalog = await readCatalog();
    const book = catalog.books.find((b) => b.driveId === req.params.driveId);
    if (!book) {
      throw new HttpError(
        404,
        "book_not_in_catalog",
        "Livro não está no catálogo sincronizado (só arquivos da pasta publicada são servidos).",
      );
    }
    const drive = await createDriveClient(mustConfig());
    const range = req.header("range");
    let upstream;
    try {
      upstream = await drive.files.get(
        { fileId: book.driveId, alt: "media", supportsAllDrives: true },
        {
          responseType: "stream",
          headers: range ? { Range: range } : undefined,
        },
      );
    } catch (err) {
      throw new HttpError(
        502,
        "drive_api_error",
        `Não foi possível baixar o PDF do Drive: ${(err as Error).message}`,
      );
    }

    const headers = upstream.headers as Record<string, string | undefined>;
    res.status(range && headers["content-range"] ? 206 : 200);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(book.name)}`,
    );
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=3600");
    if (headers["content-length"]) res.setHeader("Content-Length", headers["content-length"]);
    else if (!range && book.size !== null) res.setHeader("Content-Length", String(book.size));
    if (headers["content-range"]) res.setHeader("Content-Range", headers["content-range"]);

    const stream = upstream.data as unknown as Readable;
    stream.on("error", (err) => {
      console.error("[bibliotheca] erro no stream do PDF:", err.message);
      res.destroy(err);
    });
    req.on("close", () => stream.destroy());
    stream.pipe(res);
  }),
);

/** Desconecta (admin): revoga o token se possível e apaga estado + catálogo. */
app.post(
  "/api/drive/disconnect",
  requireAdmin,
  wrap(async (_req, res) => {
    const state = await readState();
    let revoked = false;
    const { config } = googleConfig();
    if (config && state.refreshToken) {
      try {
        await createOAuthClient(config, state.refreshToken).revokeToken(state.refreshToken);
        revoked = true;
      } catch {
        revoked = false; // token pode já estar inválido; seguimos apagando localmente
      }
    }
    await writeState({});
    await writeCatalog({ updatedAt: null, folder: null, books: [] });
    await appendLog({
      level: "info",
      event: "drive.disconnected",
      message: "Drive desconectado; estado local e catálogo apagados.",
      details: { revoked },
    });
    res.json({ ok: true, disconnected: true, tokenRevoked: revoked, catalogCleared: true });
  }),
);

/** Logs recentes (admin). ?limit= (padrão 100, máx. 500), mais recentes primeiro. */
app.get(
  "/api/logs",
  requireAdmin,
  wrap(async (req, res) => {
    const requested = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(requested)
      ? Math.min(500, Math.max(1, Math.floor(requested)))
      : 100;
    const logs = await readJson<LogEntry[]>(LOGS_FILE, []);
    res.json({ count: Math.min(limit, logs.length), logs: logs.slice(-limit).reverse() });
  }),
);

app.use((_req, res) => {
  res.status(404).json({ error: "not_found", message: "Rota não encontrada." });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, message: err.message });
    return;
  }
  console.error("[bibliotheca] erro inesperado:", err);
  res.status(500).json({ error: "internal_error", message: "Erro interno do servidor." });
});

app.listen(PORT, HOST, () => {
  const { config, missing } = googleConfig();
  console.log(`[bibliotheca] servidor em http://${HOST}:${PORT}`);
  if (!config) {
    console.log(
      `[bibliotheca] Google não configurado (faltam: ${missing.join(", ")}). ` +
        "Veja docs/GOOGLE_DRIVE.md — /api/drive/status lista as pendências.",
    );
  }
  if (!adminToken() && discordAdminIds().size === 0) {
    console.log(
      "[bibliotheca] ADMIN_TOKEN/DISCORD_ADMIN_IDS não configurados: rotas administrativas retornam 503.",
    );
  }
  const discord = discordConfigFromEnv(process.env);
  if (!discord.config) {
    console.log(
      `[bibliotheca] Discord não configurado (faltam: ${discord.missing.join(", ")}). ` +
        "Veja docs/DISCORD_E_DRIVE.md.",
    );
  } else {
    console.log(
      `[bibliotheca] Login Discord ativo${discord.config.guildId ? " (restrito ao servidor configurado)" : ""}; ` +
        `acervo ${isAuthRequired() ? "exige login" : "público (REQUIRE_DISCORD_AUTH=false)"}.`,
    );
  }
  if (devAuthEnabled(process.env)) {
    console.log(
      "[bibliotheca] ATENÇÃO: ALLOW_DEV_AUTH=true — bypass de login de DESENVOLVIMENTO ativo.",
    );
  }
});
