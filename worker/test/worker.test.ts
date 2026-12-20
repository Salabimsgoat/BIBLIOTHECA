import { test } from "node:test";
import assert from "node:assert/strict";
import {
  corsHeaders, discordIdFromClaims, handleRequest, isPublicHttpUrl,
  isValidContentType, isValidObjectPath, presignR2Url, type Env,
} from "../src/index.ts";

const env = {
  BOOKS: { delete: async () => undefined, put: async () => undefined },
  R2_ACCOUNT_ID: "conta123",
  R2_BUCKET: "bibliotheca-books",
  R2_ACCESS_KEY_ID: "chave-publica",
  R2_SECRET_ACCESS_KEY: "segredo-de-teste",
  SUPABASE_URL: "https://projeto.supabase.co",
  SUPABASE_ANON_KEY: "anon",
} as unknown as Env;

test("CORS só para origens permitidas", () => {
  assert.equal(
    corsHeaders("https://salabimsgoat.github.io", env)["Access-Control-Allow-Origin"],
    "https://salabimsgoat.github.io",
  );
  assert.deepEqual(corsHeaders("https://site-malicioso.example", env), {});
  assert.deepEqual(corsHeaders(null, env), {});
});

test("caminhos de objeto restritos ao acervo", () => {
  assert.ok(isValidObjectPath("pdfs/abc-livro.pdf"));
  assert.ok(isValidObjectPath("covers/abc.jpg"));
  assert.ok(!isValidObjectPath("../segredo.pdf"));
  assert.ok(!isValidObjectPath("pdfs/../covers/x.jpg"));
  assert.ok(!isValidObjectPath("outra/pasta.pdf"));
  assert.ok(!isValidObjectPath("pdfs/programa.exe"));
});

test("content-type coerente com o caminho", () => {
  assert.ok(isValidContentType("pdfs/a.pdf", "application/pdf"));
  assert.ok(!isValidContentType("pdfs/a.pdf", "text/html"));
  assert.ok(isValidContentType("covers/a.webp", "image/webp"));
  assert.ok(!isValidContentType("covers/a.webp", "application/pdf"));
});

test("anti-SSRF: só URL pública http/https", () => {
  assert.ok(isPublicHttpUrl("https://covers.openlibrary.org/b/id/123-L.jpg"));
  assert.ok(!isPublicHttpUrl("http://169.254.169.254/latest/meta-data/"));
  assert.ok(!isPublicHttpUrl("http://localhost:8787/admin"));
  assert.ok(!isPublicHttpUrl("http://192.168.0.1/capa.jpg"));
  assert.ok(!isPublicHttpUrl("http://10.0.0.5/capa.jpg"));
  assert.ok(!isPublicHttpUrl("file:///etc/passwd"));
  assert.ok(!isPublicHttpUrl("https://usuario:senha@exemplo.com/capa.jpg"));
  assert.ok(!isPublicHttpUrl("não é url"));
});

test("discord id a partir das claims", () => {
  assert.equal(
    discordIdFromClaims({ user_metadata: { provider_id: "123456789012345678" } }),
    "123456789012345678",
  );
  assert.equal(discordIdFromClaims({ user_metadata: {} }), null);
});

test("URL pré-assinada SigV4 tem host, expiração e assinatura", async () => {
  const url = await presignR2Url(env, "GET", "pdfs/abc-livro.pdf", 1800,
    new Date("2026-12-20T00:00:00Z"));
  const parsed = new URL(url);
  assert.equal(parsed.hostname, "conta123.r2.cloudflarestorage.com");
  assert.equal(parsed.pathname, "/bibliotheca-books/pdfs/abc-livro.pdf");
  assert.equal(parsed.searchParams.get("X-Amz-Expires"), "1800");
  assert.match(parsed.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
  assert.ok(!url.includes("segredo-de-teste"));
});

test("rotas: método, rota desconhecida e falta de login", async () => {
  const get = await handleRequest(
    new Request("https://worker.example/sign-download", { method: "GET" }), env,
  );
  assert.equal(get.status, 405);

  const unknown = await handleRequest(
    new Request("https://worker.example/nada", { method: "POST", body: "{}" }), env,
  );
  assert.equal(unknown.status, 404);

  const noAuth = await handleRequest(
    new Request("https://worker.example/sign-download", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://salabimsgoat.github.io" },
      body: JSON.stringify({ path: "pdfs/a.pdf" }),
    }), env,
  );
  assert.equal(noAuth.status, 401);
  assert.equal(
    noAuth.headers.get("Access-Control-Allow-Origin"),
    "https://salabimsgoat.github.io",
  );

  const badOrigin = await handleRequest(
    new Request("https://worker.example/sign-download", {
      method: "POST",
      headers: { Origin: "https://site-malicioso.example" },
      body: "{}",
    }), env,
  );
  assert.equal(badOrigin.status, 403);
});
