import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIDENT_SCORE, docToMatch, scoreMatch, similarity, suggestCategory,
} from "./openlibrary.ts";

test("similaridade ignora acentos e caixa", () => {
  assert.equal(similarity("Memórias Póstumas", "memorias postumas"), 1);
  assert.ok(similarity("Dom Casmurro", "Dom Casmurro: romance") > 0.6);
  assert.equal(similarity("Frankenstein", "Dracula"), 0);
});

test("score prefere título+autor certos e edição com capa", () => {
  const certo = scoreMatch("Dom Casmurro", "Machado de Assis", {
    title: "Dom Casmurro", author_name: ["Machado de Assis"], cover_i: 123,
  });
  const errado = scoreMatch("Dom Casmurro", "Machado de Assis", {
    title: "Memórias Póstumas de Brás Cubas", author_name: ["Machado de Assis"],
  });
  assert.ok(certo >= CONFIDENT_SCORE);
  assert.ok(certo > errado);
});

test("docToMatch monta capa, isbn e chaves", () => {
  const match = docToMatch({
    key: "/works/OL123W",
    title: "Frankenstein",
    author_name: ["Mary Shelley"],
    first_publish_year: 1818,
    cover_i: 456,
    isbn: ["9780141439471", "0141439475"],
    subject: ["Gothic fiction"],
    edition_key: ["OL789M"],
  }, "Frankenstein", "Mary Shelley");
  assert.equal(match?.coverUrl, "https://covers.openlibrary.org/b/id/456-L.jpg");
  assert.equal(match?.isbn, "9780141439471");
  assert.equal(match?.editionKey, "OL789M");
  assert.ok((match?.score ?? 0) >= CONFIDENT_SCORE);
});

test("categoria sugerida a partir dos assuntos", () => {
  assert.equal(suggestCategory(["Gothic fiction", "Horror"], "Acervo"), "Clássicos Góticos");
  assert.equal(suggestCategory(["Brazilian literature"], "Acervo"), "Literatura Brasileira");
  assert.equal(suggestCategory([], "Acervo da Comunidade"), "Acervo da Comunidade");
});
