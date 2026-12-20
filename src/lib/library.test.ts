import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SEED_BOOKS, THEME_PRESETS, compareAlphabetical, filterBooks, shelfGroup,
  type CatalogFilter, type LibraryBook,
} from "./library.ts";

const base: CatalogFilter = { query: "", category: "all", favoritesOnly: false, sort: "category" };

const fixture = (
  id: string, title: string, author: string, category: string, year: number,
): LibraryBook => ({
  id, title, author, category, year, source: "supabase",
  storagePath: `pdfs/${id}.pdf`, coverColor: "#3a2418",
  addedAt: "2026-12-20T00:00:00.000Z",
});

const BOOKS: LibraryBook[] = [
  fixture("1", "Dom Casmurro", "Machado de Assis", "Literatura Brasileira", 1899),
  fixture("2", "Memórias Póstumas de Brás Cubas", "Machado de Assis", "Literatura Brasileira", 1881),
  fixture("3", "Frankenstein", "Mary Shelley", "Clássicos Góticos", 1818),
  fixture("4", "Dracula", "Bram Stoker", "Clássicos Góticos", 1897),
  fixture("5", "Meditations", "Marcus Aurelius", "Filosofia & Ensaios", 180),
];

test("acervo começa do zero: nenhum livro-semente/demonstração", () => {
  assert.equal(SEED_BOOKS.length, 0);
});

test("busca ignora acentos e caixa", () => {
  const found = filterBooks(BOOKS, { ...base, query: "memorias postumas" }, new Set());
  assert.equal(found.length, 1);
  assert.match(found[0]!.title, /Brás Cubas/);
});

test("filtro por categoria e favoritos", () => {
  const goticos = filterBooks(BOOKS, { ...base, category: "Clássicos Góticos" }, new Set());
  assert.equal(goticos.length, 2);
  const favs = filterBooks(
    BOOKS, { ...base, favoritesOnly: true }, new Set([BOOKS[0]!.id]),
  );
  assert.equal(favs.length, 1);
});

test("ordenação por ano e por autor", () => {
  const byYear = filterBooks(BOOKS, { ...base, sort: "year" }, new Set());
  assert.equal(byYear[0]!.title, "Meditations");
  const byAuthor = filterBooks(BOOKS, { ...base, sort: "author" }, new Set());
  const authors = byAuthor.map((b) => b.author);
  assert.deepEqual(authors, [...authors].sort((a, b) => a.localeCompare(b, "pt-BR")));
});

test("agrupamento em prateleiras por categoria/autor/ordenação", () => {
  const book = BOOKS[0]!;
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
  const byTitle = filterBooks(BOOKS, { ...base, sort: "title" }, new Set());
  const sorted = [...byTitle].sort((a, b) => compareAlphabetical(a.title, b.title));
  assert.deepEqual(byTitle.map((b) => b.id), sorted.map((b) => b.id));
});
