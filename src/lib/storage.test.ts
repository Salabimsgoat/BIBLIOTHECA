import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOKS_BUCKET, validateRemoteCoverUrl } from "./storage.ts";

test("bucket de arquivos é o privado books do Supabase Storage", () => {
  assert.equal(BOOKS_BUCKET, "books");
});

test("validateRemoteCoverUrl aceita http/https público", () => {
  assert.equal(
    validateRemoteCoverUrl("https://covers.openlibrary.org/b/id/1-L.jpg").hostname,
    "covers.openlibrary.org",
  );
  assert.equal(validateRemoteCoverUrl("http://exemplo.com/capa.png").protocol, "http:");
});

test("validateRemoteCoverUrl recusa inválida, não-http e endereço privado", () => {
  assert.throws(() => validateRemoteCoverUrl("não é url"), /inválida/);
  assert.throws(() => validateRemoteCoverUrl("file:///etc/passwd"), /http\/https/);
  assert.throws(() => validateRemoteCoverUrl("https://localhost/capa.jpg"), /não é público/);
  assert.throws(() => validateRemoteCoverUrl("https://127.0.0.1/capa.jpg"), /não é público/);
  assert.throws(() => validateRemoteCoverUrl("https://192.168.0.1/capa.jpg"), /não é público/);
  assert.throws(() => validateRemoteCoverUrl("https://169.254.169.254/latest"), /não é público/);
});
