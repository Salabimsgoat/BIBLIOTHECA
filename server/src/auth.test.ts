import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authRequired,
  devAuthEnabled,
  discordAvatarUrl,
  discordConfigFromEnv,
  discordScopes,
  parseCookies,
  sanitizeUserLibrary,
  sessionCookieHeader,
  signSessionToken,
  verifySessionCookie,
} from "./auth.js";

const FULL_ENV = {
  DISCORD_CLIENT_ID: "123",
  DISCORD_CLIENT_SECRET: "segredo",
  DISCORD_REDIRECT_URI: "http://localhost:8787/api/auth/discord/callback",
  SESSION_SECRET: "x".repeat(64),
} as NodeJS.ProcessEnv;

describe("configuração Discord", () => {
  it("sem credenciais lista pendências (nada simulado)", () => {
    const { config, missing } = discordConfigFromEnv({} as NodeJS.ProcessEnv);
    assert.equal(config, null);
    assert.ok(missing.some((m) => m.includes("DISCORD_CLIENT_ID")));
    assert.ok(missing.some((m) => m.includes("SESSION_SECRET")));
  });

  it("config completa + guild/admins opcionais", () => {
    const { config } = discordConfigFromEnv({
      ...FULL_ENV,
      DISCORD_GUILD_ID: "999",
      DISCORD_ADMIN_IDS: "111, 222",
    });
    assert.equal(config?.guildId, "999");
    assert.deepEqual([...(config?.adminIds ?? [])], ["111", "222"]);
    assert.equal(discordScopes("999"), "identify guilds.members.read");
    assert.equal(discordScopes(null), "identify");
  });

  it("auth exigida: configurado exige; flag explícita manda", () => {
    assert.equal(authRequired({} as NodeJS.ProcessEnv, true), true);
    assert.equal(authRequired({} as NodeJS.ProcessEnv, false), false);
    assert.equal(authRequired({ REQUIRE_DISCORD_AUTH: "false" } as NodeJS.ProcessEnv, true), false);
    assert.equal(authRequired({ REQUIRE_DISCORD_AUTH: "true" } as NodeJS.ProcessEnv, false), true);
  });

  it("bypass dev só explícito e fora de produção", () => {
    assert.equal(devAuthEnabled({} as NodeJS.ProcessEnv), false);
    assert.equal(devAuthEnabled({ ALLOW_DEV_AUTH: "true" } as NodeJS.ProcessEnv), true);
    assert.equal(
      devAuthEnabled({ ALLOW_DEV_AUTH: "true", NODE_ENV: "production" } as NodeJS.ProcessEnv),
      false,
    );
  });
});

describe("cookie de sessão", () => {
  it("assinatura HMAC detecta adulteração", () => {
    const signed = signSessionToken("token-abc", "s".repeat(32));
    assert.equal(verifySessionCookie(signed, "s".repeat(32)), "token-abc");
    assert.equal(verifySessionCookie(`${signed}x`, "s".repeat(32)), null);
    assert.equal(verifySessionCookie(signed, "outro-segredo-com-32-caracteres!!"), null);
    assert.equal(verifySessionCookie(undefined, "s".repeat(32)), null);
  });

  it("header httpOnly + SameSite + Secure quando pedido", () => {
    const header = sessionCookieHeader("v", { secure: true, sameSite: "Lax", maxAgeSeconds: 60 });
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Lax/);
    assert.match(header, /Secure/);
    assert.deepEqual(parseCookies("a=1; bibliotheca_session=x.y; b=2"), {
      a: "1",
      bibliotheca_session: "x.y",
      b: "2",
    });
  });

  it("avatar do CDN do Discord", () => {
    assert.equal(
      discordAvatarUrl("42", "abc"),
      "https://cdn.discordapp.com/avatars/42/abc.png?size=128",
    );
    assert.match(discordAvatarUrl("42", "a_abc") ?? "", /\.gif/);
    assert.equal(discordAvatarUrl("42", null), null);
  });
});

describe("sanitizeUserLibrary", () => {
  it("limpa tipos inválidos e deduplica", () => {
    const library = sanitizeUserLibrary({
      favorites: ["a", "a", 42, "b"],
      progress: { livro: { page: 12.9, total: 300 }, ruim: { page: "x" } },
      bookmarks: { livro: [3, 3, 7, -1] },
    });
    assert.deepEqual(library?.favorites, ["a", "b"]);
    assert.equal(library?.progress.livro?.page, 12);
    assert.equal(library?.progress.ruim, undefined);
    assert.deepEqual(library?.bookmarks.livro, [3, 7]);
    assert.equal(sanitizeUserLibrary("nope"), null);
  });
});
