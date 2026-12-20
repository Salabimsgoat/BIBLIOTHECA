import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SEED_BOOKS, THEME_PRESETS, compareAlphabetical, filterBooks, shelfGroup, type CatalogFilter,
} from "./library.ts";

const base: CatalogFilter = { query: "", category: "all", favoritesOnly: false, sort: "category" };

test("acervo-semente tem 15 volumes reais com PDF e proveniência", () => {
  assert.equal(SEED_BOOKS.length, 15);
  for (const book of SEED_BOOKS) {
    assert.ok(book.pdfUrl?.endsWith(".pdf"), book.title);
    assert.ok(book.pages && book.pages > 50, book.title);
    assert.match(book.provenance ?? "", /Project Gutenberg/);
  }
});

test("busca ignora acentos e caixa", () => {
  const found = filterBooks(SEED_BOOKS, { ...base, query: "memorias postumas" }, new Set());
  assert.equal(found.length, 1);
  assert.match(found[0]!.title, /Brás Cubas/);
});

test("filtro por categoria e favoritos", () => {
  const goticos = filterBooks(SEED_BOOKS, { ...base, category: "Clássicos Góticos" }, new Set());
  assert.equal(goticos.length, 3);
  const favs = filterBooks(
    SEED_BOOKS, { ...base, favoritesOnly: true }, new Set([SEED_BOOKS[0]!.id]),
  );
  assert.equal(favs.length, 1);
});

test("ordenação por ano e por autor", () => {
  const byYear = filterBooks(SEED_BOOKS, { ...base, sort: "year" }, new Set());
  assert.equal(byYear[0]!.title, "Meditations");
  const byAuthor = filterBooks(SEED_BOOKS, { ...base, sort: "author" }, new Set());
  const authors = byAuthor.map((b) => b.author);
  assert.deepEqual(authors, [...authors].sort((a, b) => a.localeCompare(b, "pt-BR")));
});

test("agrupamento em prateleiras por categoria/autor/ordenação", () => {
  const book = SEED_BOOKS[0]!;
  assert.equal(shelfGroup(book, "category", 0).groupLabel, "Literatura Brasileira");
  assert.equal(shelfGroup(book, "author", 0).groupLabel, "Machado de Assis");
  assert.match(shelfGroup(book, "title", 9).groupLabel, /Acervo A–Z · 2/);
});

test("cinco temas prontos, começando pelo Gótico Dourado do pedido", () => {
  assert.equal(THEME_PRESETS.length, 5);
  assert.equal(THEME_PRESETS[0]!.bg, "#0E0D0C");
  assert.equal(THEME_PRESETS[0]!.gold, "#C5A572");
  assert.deepEqual(
    THEME_PRESETS.map((t) => t.name),
    ["Gótico Dourado", "Biblioteca Clássica", "Dark Academia", "Minimalista", "Roxo Imperial"],
  );
});

test("ordenação alfabética padrão: título A–Z sem acento/artigo inicial", () => {
  const titles = ["Zebra", "Árvore", "O Cortiço", "Dom Casmurro", "A Hora da Estrela"];
  assert.deepEqual([...titles].sort(compareAlphabetical), [
    "Árvore", "O Cortiço", "Dom Casmurro", "A Hora da Estrela", "Zebra",
  ]);
  const byTitle = filterBooks(SEED_BOOKS, { ...base, sort: "title" }, new Set());
  const sorted = [...byTitle].sort((a, b) => compareAlphabetical(a.title, b.title));
  assert.deepEqual(byTitle.map((b) => b.id), sorted.map((b) => b.id));
});
