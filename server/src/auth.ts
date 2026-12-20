/**
 * Helpers puros da autenticação Discord (sem rede/IO — testáveis).
 * O fluxo OAuth2 em si vive em index.ts; aqui ficam configuração,
 * cookies de sessão, URL do avatar e validação da biblioteca pessoal.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { UserLibrary } from "./db.js";

export interface DiscordConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Se definido, só membros deste servidor entram. */
  guildId: string | null;
  adminIds: Set<string>;
  sessionSecret: string;
}

export function discordConfigFromEnv(
  env: NodeJS.ProcessEnv,
): { config: DiscordConfig | null; missing: string[] } {
  const clientId = env.DISCORD_CLIENT_ID?.trim();
  const clientSecret = env.DISCORD_CLIENT_SECRET?.trim();
  const redirectUri = env.DISCORD_REDIRECT_URI?.trim();
  const sessionSecret = env.SESSION_SECRET?.trim();
  const missing: string[] = [];
  if (!clientId) missing.push("DISCORD_CLIENT_ID");
  if (!clientSecret) missing.push("DISCORD_CLIENT_SECRET");
  if (!redirectUri) missing.push("DISCORD_REDIRECT_URI");
  if (!sessionSecret || sessionSecret.length < 32) {
    missing.push("SESSION_SECRET (mín. 32 caracteres; gere com: openssl rand -hex 32)");
  }
  if (missing.length > 0) return { config: null, missing };
  return {
    config: {
      clientId: clientId as string,
      clientSecret: clientSecret as string,
      redirectUri: redirectUri as string,
      guildId: env.DISCORD_GUILD_ID?.trim() || null,
      adminIds: parseIdList(env.DISCORD_ADMIN_IDS),
      sessionSecret: sessionSecret as string,
    },
    missing,
  };
}

export function parseIdList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(/[,\s]+/)
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

/**
 * O login Discord é exigido para ver o acervo quando:
 *  - REQUIRE_DISCORD_AUTH=true (explícito), ou
 *  - o Discord está configurado e REQUIRE_DISCORD_AUTH não é "false".
 * Sem Discord configurado e sem exigência explícita, o backend roda em
 * modo aberto/demonstração (catálogo público, rotulado na UI).
 */
export function authRequired(env: NodeJS.ProcessEnv, discordConfigured: boolean): boolean {
  const flag = env.REQUIRE_DISCORD_AUTH?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return discordConfigured;
}

/**
 * Bypass de desenvolvimento: SÓ com ALLOW_DEV_AUTH=true explícito e fora de
 * produção. Nunca é padrão; a UI rotula o usuário como "dev".
 */
export function devAuthEnabled(env: NodeJS.ProcessEnv): boolean {
  return (
    env.ALLOW_DEV_AUTH?.trim().toLowerCase() === "true" &&
    env.NODE_ENV?.trim().toLowerCase() !== "production"
  );
}

/** Escopos mínimos: identify; guilds.members.read só p/ restringir servidor. */
export function discordScopes(guildId: string | null): string {
  return guildId ? "identify guilds.members.read" : "identify";
}

export function discordAvatarUrl(
  userId: string,
  avatarHash: string | null | undefined,
): string | null {
  if (!avatarHash) return null;
  const ext = avatarHash.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${userId}/${avatarHash}.${ext}?size=128`;
}

/* ---------------- cookie de sessão assinado ---------------- */

export const SESSION_COOKIE = "bibliotheca_session";

/** Assina o token da sessão (HMAC) p/ detectar cookie adulterado. */
export function signSessionToken(token: string, secret: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64url");
  return `${token}.${signature}`;
}

export function verifySessionCookie(
  value: string | undefined,
  secret: string | null,
): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const token = value.slice(0, dot);
  if (!secret) return token; // dev sem SESSION_SECRET: token opaco + hash no DB
  const expected = signSessionToken(token, secret);
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? token : null;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export interface CookieOptions {
  secure: boolean;
  sameSite: "Lax" | "Strict" | "None";
  maxAgeSeconds: number;
}

export function sessionCookieHeader(value: string, options: CookieOptions): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    `SameSite=${options.sameSite}`,
    `Max-Age=${options.maxAgeSeconds}`,
  ];
  if (options.secure || options.sameSite === "None") parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookieHeader(options: CookieOptions): string {
  return sessionCookieHeader("", { ...options, maxAgeSeconds: 0 });
}

/* ---------------- validação da biblioteca pessoal ---------------- */

const MAX_FAVORITES = 5000;
const MAX_PROGRESS_ENTRIES = 5000;

/** Sanitiza o payload de PUT /api/me/library (nunca confia no cliente). */
export function sanitizeUserLibrary(input: unknown): UserLibrary | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;

  const favorites = Array.isArray(raw.favorites)
    ? [...new Set(raw.favorites.filter((f): f is string => typeof f === "string" && f.length <= 200))].slice(0, MAX_FAVORITES)
    : [];

  const progress: UserLibrary["progress"] = {};
  if (raw.progress && typeof raw.progress === "object") {
    for (const [bookId, value] of Object.entries(raw.progress as Record<string, unknown>)) {
      if (Object.keys(progress).length >= MAX_PROGRESS_ENTRIES) break;
      if (!value || typeof value !== "object" || bookId.length > 200) continue;
      const entry = value as Record<string, unknown>;
      const page = Number(entry.page);
      const total = Number(entry.total);
      if (!Number.isFinite(page) || page < 1) continue;
      progress[bookId] = {
        page: Math.floor(page),
        total: Number.isFinite(total) && total >= 0 ? Math.floor(total) : 0,
        updatedAt:
          typeof entry.updatedAt === "string" ? entry.updatedAt : new Date().toISOString(),
      };
    }
  }

  const bookmarks: UserLibrary["bookmarks"] = {};
  if (raw.bookmarks && typeof raw.bookmarks === "object") {
    for (const [bookId, value] of Object.entries(raw.bookmarks as Record<string, unknown>)) {
      if (Object.keys(bookmarks).length >= MAX_PROGRESS_ENTRIES) break;
      if (!Array.isArray(value) || bookId.length > 200) continue;
      bookmarks[bookId] = [
        ...new Set(
          value
            .map((p) => Number(p))
            .filter((p) => Number.isFinite(p) && p >= 1)
            .map((p) => Math.floor(p)),
        ),
      ].slice(0, 1000);
    }
  }

  return { favorites, progress, bookmarks };
}
