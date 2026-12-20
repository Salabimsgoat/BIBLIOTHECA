/**
 * Persistência do backend em SQLite (node:sqlite, embutido no Node 22.5+;
 * sem dependência nativa extra). Guarda o que é compartilhado/pessoal:
 *
 *  - users:          quem entrou com Discord (id, nome, avatar).
 *  - sessions:       sessões de login (só o HASH do token vai ao banco;
 *                    o token em si vive no cookie httpOnly do navegador).
 *  - user_library:   favoritos/progresso/marcadores por usuário Discord.
 *  - book_overrides: correções manuais do bibliotecário sobre livros do
 *                    Drive universal (título/autor/categoria/ano/...).
 *                    Sobrevivem a novas sincronizações.
 *
 * O estado do Drive (refresh token da conta universal + catálogo) continua
 * nos JSON de server/data/ (state.json/catalog.json) — ver index.ts.
 * Instância única: para múltiplas instâncias, migrar para Postgres.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface DiscordUser {
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isDev: boolean;
  createdAt: string;
  lastLoginAt: string;
}

export interface UserLibrary {
  favorites: string[];
  progress: Record<string, { page: number; total: number; updatedAt: string }>;
  bookmarks: Record<string, number[]>;
}

export interface BookOverride {
  driveId: string;
  title?: string;
  author?: string;
  category?: string;
  year?: number;
  description?: string;
  coverImage?: string | null;
  updatedAt: string;
  updatedBy?: string;
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias

export class BibliothecaDb {
  private db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(dataDir, "bibliotheca.db"));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS users (
        discord_id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        display_name TEXT NOT NULL,
        avatar_url TEXT,
        is_dev INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_login_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        discord_id TEXT NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_library (
        discord_id TEXT PRIMARY KEY REFERENCES users(discord_id) ON DELETE CASCADE,
        data_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS book_overrides (
        drive_id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT
      );
    `);
  }

  /* ---------------- usuários / sessões ---------------- */

  upsertUser(input: {
    discordId: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    isDev?: boolean;
  }): DiscordUser {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (discord_id, username, display_name, avatar_url, is_dev, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(discord_id) DO UPDATE SET
           username = excluded.username,
           display_name = excluded.display_name,
           avatar_url = excluded.avatar_url,
           last_login_at = excluded.last_login_at`,
      )
      .run(
        input.discordId,
        input.username,
        input.displayName,
        input.avatarUrl,
        input.isDev ? 1 : 0,
        now,
        now,
      );
    return this.getUser(input.discordId) as DiscordUser;
  }

  getUser(discordId: string): DiscordUser | null {
    const row = this.db
      .prepare("SELECT * FROM users WHERE discord_id = ?")
      .get(discordId) as Record<string, unknown> | undefined;
    return row ? rowToUser(row) : null;
  }

  listUsers(): DiscordUser[] {
    const rows = this.db
      .prepare("SELECT * FROM users ORDER BY last_login_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToUser);
  }

  /** Cria sessão e devolve o token (vai só para o cookie httpOnly). */
  createSession(discordId: string): { token: string; expiresAt: string } {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    this.db
      .prepare(
        "INSERT INTO sessions (token_hash, discord_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(hashToken(token), discordId, now.toISOString(), expiresAt);
    // Limpeza oportunista de sessões vencidas.
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now.toISOString());
    return { token, expiresAt };
  }

  userForSessionToken(token: string | undefined): DiscordUser | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT u.* FROM sessions s JOIN users u ON u.discord_id = s.discord_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(hashToken(token), new Date().toISOString()) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToUser(row) : null;
  }

  deleteSession(token: string | undefined): void {
    if (!token) return;
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  }

  /* ---------------- biblioteca pessoal ---------------- */

  getUserLibrary(discordId: string): UserLibrary {
    const row = this.db
      .prepare("SELECT data_json FROM user_library WHERE discord_id = ?")
      .get(discordId) as { data_json: string } | undefined;
    if (!row) return { favorites: [], progress: {}, bookmarks: {} };
    try {
      const parsed = JSON.parse(row.data_json) as Partial<UserLibrary>;
      return {
        favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
        progress: parsed.progress ?? {},
        bookmarks: parsed.bookmarks ?? {},
      };
    } catch {
      return { favorites: [], progress: {}, bookmarks: {} };
    }
  }

  saveUserLibrary(discordId: string, library: UserLibrary): void {
    this.db
      .prepare(
        `INSERT INTO user_library (discord_id, data_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(discord_id) DO UPDATE SET
           data_json = excluded.data_json, updated_at = excluded.updated_at`,
      )
      .run(discordId, JSON.stringify(library), new Date().toISOString());
  }

  /* ---------------- overrides do bibliotecário ---------------- */

  getOverrides(): Map<string, BookOverride> {
    const rows = this.db.prepare("SELECT data_json FROM book_overrides").all() as Array<{
      data_json: string;
    }>;
    const map = new Map<string, BookOverride>();
    for (const row of rows) {
      try {
        const override = JSON.parse(row.data_json) as BookOverride;
        if (override.driveId) map.set(override.driveId, override);
      } catch {
        /* linha corrompida é ignorada, não derruba o catálogo */
      }
    }
    return map;
  }

  saveOverride(override: BookOverride): void {
    this.db
      .prepare(
        `INSERT INTO book_overrides (drive_id, data_json, updated_at, updated_by)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(drive_id) DO UPDATE SET
           data_json = excluded.data_json,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      )
      .run(
        override.driveId,
        JSON.stringify(override),
        override.updatedAt,
        override.updatedBy ?? null,
      );
  }

  deleteOverride(driveId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM book_overrides WHERE drive_id = ?")
      .run(driveId);
    return Number(result.changes) > 0;
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function rowToUser(row: Record<string, unknown>): DiscordUser {
  return {
    discordId: String(row.discord_id),
    username: String(row.username),
    displayName: String(row.display_name),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    isDev: Number(row.is_dev) === 1,
    createdAt: String(row.created_at),
    lastLoginAt: String(row.last_login_at),
  };
}
