import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  alphabeticalKey,
  compareAlphabetical,
  identifyBook,
  looksLikePersonName,
} from "./identify.js";

describe("identifyBook — convenções de nome de arquivo", () => {
  it("Autor - Título", () => {
    const book = identifyBook("Machado de Assis - Dom Casmurro.pdf");
    assert.equal(book.author, "Machado de Assis");
    assert.equal(book.title, "Dom Casmurro");
    assert.equal(book.identification, "filename");
  });

  it("Título - Autor (título longo não parece pessoa)", () => {
    const book = identifyBook("Memórias Póstumas de Brás Cubas - Machado de Assis.pdf");
    assert.equal(book.title, "Memórias Póstumas de Brás Cubas");
    assert.equal(book.author, "Machado de Assis");
  });

  it("Sobrenome, Nome - Título inverte o autor", () => {
    const book = identifyBook("Assis, Machado de - Quincas Borba.pdf");
    assert.equal(book.author, "Machado de Assis");
    assert.equal(book.title, "Quincas Borba");
  });

  it("Título - Sobrenome, Nome", () => {
    const book = identifyBook("Frankenstein - Shelley, Mary.pdf");
    assert.equal(book.title, "Frankenstein");
    assert.equal(book.author, "Mary Shelley");
  });

  it("underscores, ano entre parênteses e numeração inicial", () => {
    const book = identifyBook("01_-_Machado_de_Assis_-_Dom_Casmurro_(1899).pdf");
    assert.equal(book.author, "Machado de Assis");
    assert.equal(book.title, "Dom Casmurro");
    assert.equal(book.year, 1899);
  });

  it("ano entre colchetes e tags de arquivo removidas", () => {
    const book = identifyBook("[ebook] Bram Stoker - Dracula [1897].pdf");
    assert.equal(book.author, "Bram Stoker");
    assert.equal(book.title, "Dracula");
    assert.equal(book.year, 1897);
  });

  it("Autor - Título - Ano", () => {
    const book = identifyBook("Jane Austen - Pride and Prejudice - 1813.pdf");
    assert.equal(book.author, "Jane Austen");
    assert.equal(book.title, "Pride and Prejudice");
    assert.equal(book.year, 1813);
  });

  it("Título (Autor) e Título por Autor", () => {
    assert.deepEqual(
      (({ title, author }) => ({ title, author }))(identifyBook("O Cortiço (Aluísio Azevedo).pdf")),
      { title: "O Cortiço", author: "Aluísio Azevedo" },
    );
    const by = identifyBook("A Hora da Estrela por Clarice Lispector.pdf");
    assert.equal(by.title, "A Hora da Estrela");
    assert.equal(by.author, "Clarice Lispector");
  });

  it("Autor - Série - Título mantém série no título", () => {
    const book = identifyBook("J. R. R. Tolkien - O Senhor dos Anéis - A Sociedade do Anel.pdf");
    assert.equal(book.author, "J. R. R. Tolkien");
    assert.match(book.title, /Sociedade do Anel/);
  });

  it("CAIXA ALTA vira caixa de título com partículas minúsculas", () => {
    const book = identifyBook("MACHADO DE ASSIS - DOM CASMURRO.pdf");
    assert.equal(book.author, "Machado de Assis");
    assert.equal(book.title, "Dom Casmurro");
  });

  it("sem autor identificável: só título, autor desconhecido", () => {
    const book = identifyBook("Manual de Sobrevivência Urbana.pdf");
    assert.equal(book.title, "Manual de Sobrevivência Urbana");
    assert.equal(book.author, "Autor desconhecido");
    assert.equal(book.identification, "filename-title-only");
  });

  it("metadados do Drive (properties/description) vencem o nome do arquivo", () => {
    const fromProps = identifyBook("arquivo123.pdf", {
      properties: { title: "Dom Casmurro", author: "Machado de Assis", year: "1899" },
    });
    assert.equal(fromProps.title, "Dom Casmurro");
    assert.equal(fromProps.year, 1899);
    assert.equal(fromProps.identification, "metadata");

    const fromDesc = identifyBook("scan-final-v2.pdf", {
      description: "Título: A Hora da Estrela\nAutor: Clarice Lispector\nAno: 1977",
    });
    assert.equal(fromDesc.title, "A Hora da Estrela");
    assert.equal(fromDesc.author, "Clarice Lispector");
    assert.equal(fromDesc.year, 1977);
  });
});

describe("ordenação alfabética pt-BR", () => {
  it("ignora acentos e artigo inicial na chave", () => {
    assert.equal(alphabeticalKey("O Cortiço"), "cortico");
    assert.equal(alphabeticalKey("A Hora da Estrela"), "hora da estrela");
    assert.equal(alphabeticalKey("Águas de Março"), "aguas de marco");
  });

  it("ordena A–Z sem acento mandar para o fim", () => {
    const titles = ["Zebra", "Árvore", "O Cortiço", "Dom Casmurro", "A Hora da Estrela", "Éden"];
    assert.deepEqual([...titles].sort(compareAlphabetical), [
      "Árvore",
      "O Cortiço",
      "Dom Casmurro",
      "Éden",
      "A Hora da Estrela",
      "Zebra",
    ]);
  });

  it("números em ordem natural (vol. 2 antes do vol. 10)", () => {
    assert.ok(compareAlphabetical("Saga vol. 2", "Saga vol. 10") < 0);
  });
});

describe("looksLikePersonName", () => {
  it("reconhece pessoas e rejeita títulos", () => {
    assert.equal(looksLikePersonName("Machado de Assis"), true);
    assert.equal(looksLikePersonName("J. R. R. Tolkien"), true);
    assert.equal(looksLikePersonName("Assis, Machado de"), true);
    assert.equal(looksLikePersonName("O Senhor dos Anéis"), false);
    assert.equal(looksLikePersonName("Memórias Póstumas de Brás Cubas"), false);
    assert.equal(looksLikePersonName("Frankenstein"), false);
  });
});
