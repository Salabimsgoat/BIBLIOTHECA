import { test } from "node:test";
import assert from "node:assert/strict";
import {
  discordIdFromUser, isUuid, mapBookRow, storagePathFor, type BookRow,
} from "./supabase.ts";

const row: BookRow = {
  id: "11111111-2222-3333-4444-555555555555",
  title: "O Cortiço",
  author: "Aluísio Azevedo",
  category: "Literatura Brasileira",
  year: 1890,
  description: null,
  pages: 320,
  storage_path: "pdfs/111-o-cortico.pdf",
  cover_path: "covers/111.jpg",
  cover_color: null,
  created_by: "999999999999999999",
  created_at: "2026-12-20T00:00:00.000Z",
  updated_at: "2026-12-20T00:00:00.000Z",
};

test("mapBookRow: linha do Postgres vira livro da estante", () => {
  const book = mapBookRow(row, "https://exemplo/capa.jpg");
  assert.equal(book.source, "supabase");
  assert.equal(book.storagePath, "pdfs/111-o-cortico.pdf");
  assert.equal(book.coverPath, "covers/111.jpg");
  assert.equal(book.coverImage, "https://exemplo/capa.jpg");
  assert.equal(book.year, 1890);
  assert.equal(book.pages, 320);
  assert.ok(book.coverColor.startsWith("#"));
  assert.equal(book.pdfUrl, undefined); // PDF privado: só via signed URL
});

test("discordIdFromUser: provider_id, identity e ausência", () => {
  assert.equal(
    discordIdFromUser({ user_metadata: { provider_id: "123456789012345678" } }),
    "123456789012345678",
  );
  assert.equal(
    discordIdFromUser({
      user_metadata: {},
      identities: [{ provider: "discord", identity_data: { sub: "987654321098765432" } }],
    }),
    "987654321098765432",
  );
  assert.equal(discordIdFromUser({ user_metadata: { sub: "não-numérico" } }), null);
  assert.equal(discordIdFromUser({}), null);
});

test("storagePathFor: slug seguro sem acento nem caminho", () => {
  assert.equal(
    storagePathFor("Memórias Póstumas (1891).PDF", "abc"),
    "pdfs/abc-memorias-postumas-1891.pdf",
  );
  assert.equal(storagePathFor("../../etc/passwd.pdf", "x"), "pdfs/x-etc-passwd.pdf");
  assert.equal(storagePathFor(".pdf", "y"), "pdfs/y-livro.pdf");
});

test("isUuid separa livros do catálogo de uploads locais", () => {
  assert.ok(isUuid("11111111-2222-3333-4444-555555555555"));
  assert.ok(!isUuid("upload-123"));
  assert.ok(!isUuid("seed-dom-casmurro"));
});
