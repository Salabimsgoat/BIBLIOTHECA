/**
 * Testes da lógica pura de catálogo — sem rede e sem credenciais.
 * Rodar a partir da raiz do repositório:
 *   node --import tsx --test server/src/catalog.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCatalog,
  categoryLabel,
  diffCatalog,
  escapeDriveQueryValue,
  normalizeCategoryPath,
  titleFromFileName,
  type DrivePdfInput,
} from "./catalog.js";

const NOW = "2026-12-20T00:00:00.000Z";
const LATER = "2026-12-21T00:00:00.000Z";

function pdf(partial: Partial<DrivePdfInput> & { id: string }): DrivePdfInput {
  return { name: `${partial.id}.pdf`, ...partial };
}

describe("categorização por subpasta", () => {
  it("PDF na raiz da pasta selecionada fica 'Sem categoria'", () => {
    const [book] = buildCatalog([pdf({ id: "a" })], [], NOW);
    assert.equal(book.category, "Sem categoria");
    assert.deepEqual(book.categoryPath, []);
  });

  it("subpastas viram categoria com caminho relativo", () => {
    const [book] = buildCatalog(
      [pdf({ id: "a", categoryPath: ["Ficção", "Clássicos"] })],
      [],
      NOW,
    );
    assert.equal(book.category, "Ficção / Clássicos");
    assert.deepEqual(book.categoryPath, ["Ficção", "Clássicos"]);
  });

  it("normaliza caminho em string e remove trechos vazios/espaços", () => {
    assert.deepEqual(normalizeCategoryPath(" Ficção // Clássicos / "), [
      "Ficção",
      "Clássicos",
    ]);
    assert.deepEqual(normalizeCategoryPath(undefined), []);
    assert.equal(categoryLabel([]), "Sem categoria");
  });
});

describe("buildCatalog", () => {
  it("extrai título sem .pdf (case-insensitive) e mantém o nome original", () => {
    assert.equal(titleFromFileName("Dom Casmurro.PDF"), "Dom Casmurro");
    assert.equal(titleFromFileName("sem-extensao"), "sem-extensao");
    const [book] = buildCatalog([pdf({ id: "a", name: "Memórias.pdf" })], [], NOW);
    assert.equal(book.title, "Memórias");
    assert.equal(book.name, "Memórias.pdf");
    assert.equal(book.contentUrl, "/api/books/a/content");
  });

  it("converte size string da Drive API para número e tolera ausência", () => {
    const books = buildCatalog(
      [pdf({ id: "a", size: "2048" }), pdf({ id: "b" }), pdf({ id: "c", size: "x" })],
      [],
      NOW,
    );
    const byId = new Map(books.map((b) => [b.driveId, b]));
    assert.equal(byId.get("a")?.size, 2048);
    assert.equal(byId.get("b")?.size, null);
    assert.equal(byId.get("c")?.size, null);
  });

  it("deduplica o mesmo id (arquivo em duas subpastas) mantendo a 1ª ocorrência", () => {
    const books = buildCatalog(
      [
        pdf({ id: "a", categoryPath: ["Ficção"] }),
        pdf({ id: "a", categoryPath: ["Favoritos"] }),
      ],
      [],
      NOW,
    );
    assert.equal(books.length, 1);
    assert.equal(books[0].category, "Ficção");
  });

  it("preserva firstSeenAt e atualiza lastSeenAt em nova sincronização", () => {
    const first = buildCatalog([pdf({ id: "a" })], [], NOW);
    const second = buildCatalog([pdf({ id: "a" })], first, LATER);
    assert.equal(second[0].firstSeenAt, NOW);
    assert.equal(second[0].lastSeenAt, LATER);
  });

  it("ordena alfabeticamente por título (padrão da comunidade)", () => {
    const books = buildCatalog(
      [
        pdf({ id: "1", name: "Zebra.pdf", categoryPath: ["Ficção"] }),
        pdf({ id: "2", name: "Abelha.pdf", categoryPath: ["Ficção"] }),
        pdf({ id: "3", name: "Manual.pdf" }),
        pdf({ id: "4", name: "O Cortiço.pdf", categoryPath: ["Romance"] }),
      ],
      [],
      NOW,
    );
    // A–Z por título, artigo inicial ignorado: Abelha, O Cortiço, Manual, Zebra.
    assert.deepEqual(
      books.map((b) => b.driveId),
      ["2", "4", "3", "1"],
    );
  });

  it("identifica autor/ano pelo nome do arquivo", () => {
    const [book] = buildCatalog(
      [pdf({ id: "a", name: "Machado de Assis - Dom Casmurro (1899).pdf", categoryPath: ["Romance"] })],
      [],
      NOW,
    );
    assert.equal(book.title, "Dom Casmurro");
    assert.equal(book.author, "Machado de Assis");
    assert.equal(book.year, 1899);
    assert.equal(book.category, "Romance");
  });

  it("override do bibliotecário sobrevive à nova sincronização", () => {
    const overrides = new Map([
      ["a", { driveId: "a", title: "Título Corrigido", author: "Autora Certa", updatedAt: NOW }],
    ]);
    const first = buildCatalog([pdf({ id: "a", name: "arquivo-errado.pdf" })], [], NOW, overrides);
    const second = buildCatalog([pdf({ id: "a", name: "arquivo-errado.pdf" })], first, LATER, overrides);
    assert.equal(second[0].title, "Título Corrigido");
    assert.equal(second[0].author, "Autora Certa");
    assert.equal(second[0].identification, "override");
  });
});

describe("diffCatalog", () => {
  const base = buildCatalog(
    [
      pdf({ id: "fica", md5Checksum: "aaa", modifiedTime: NOW }),
      pdf({ id: "muda", md5Checksum: "bbb", modifiedTime: NOW }),
      pdf({ id: "some", md5Checksum: "ccc", modifiedTime: NOW }),
    ],
    [],
    NOW,
  );

  it("detecta novos, alterados (md5), removidos e inalterados", () => {
    const next = buildCatalog(
      [
        pdf({ id: "fica", md5Checksum: "aaa", modifiedTime: LATER }),
        pdf({ id: "muda", md5Checksum: "BBB-NOVO", modifiedTime: LATER }),
        pdf({ id: "novo", md5Checksum: "ddd", modifiedTime: LATER }),
      ],
      base,
      LATER,
    );
    const diff = diffCatalog(base, next);
    assert.deepEqual(diff.added.map((b) => b.driveId), ["novo"]);
    assert.deepEqual(diff.updated.map((b) => b.driveId), ["muda"]);
    assert.deepEqual(diff.removed.map((b) => b.driveId), ["some"]);
    // modifiedTime mudou, mas o md5 é o mesmo: conteúdo inalterado.
    assert.deepEqual(diff.unchanged.map((b) => b.driveId), ["fica"]);
  });

  it("mover para outra subpasta conta como alteração", () => {
    const next = buildCatalog(
      [pdf({ id: "fica", md5Checksum: "aaa", categoryPath: ["Ficção"] })],
      base,
      LATER,
    );
    const diff = diffCatalog(base, next);
    assert.deepEqual(diff.updated.map((b) => b.driveId), ["fica"]);
  });

  it("sem md5, usa modifiedTime/size para detectar alteração", () => {
    const before = buildCatalog(
      [pdf({ id: "a", size: "10", modifiedTime: NOW })],
      [],
      NOW,
    );
    const same = buildCatalog(
      [pdf({ id: "a", size: "10", modifiedTime: NOW })],
      before,
      LATER,
    );
    const changed = buildCatalog(
      [pdf({ id: "a", size: "11", modifiedTime: LATER })],
      before,
      LATER,
    );
    assert.equal(diffCatalog(before, same).unchanged.length, 1);
    assert.equal(diffCatalog(before, changed).updated.length, 1);
  });

  it("catálogo vazio -> tudo é novo; sincronizar vazio -> tudo removido", () => {
    assert.equal(diffCatalog([], base).added.length, base.length);
    assert.equal(diffCatalog(base, []).removed.length, base.length);
  });
});

describe("escapeDriveQueryValue", () => {
  it("escapa aspas simples e barras para a query da Drive API", () => {
    assert.equal(escapeDriveQueryValue("L'atelier"), "L\\'atelier");
    assert.equal(escapeDriveQueryValue("a\\b"), "a\\\\b");
    assert.equal(escapeDriveQueryValue("normal"), "normal");
  });
});
