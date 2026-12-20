import assert from "node:assert/strict";
import test from "node:test";
import { searchCovers } from "./covers";

type Handler = (url: string, call: number) => Response | Promise<Response>;

function mockFetch(handler: Handler): () => void {
  const original = globalThis.fetch;
  const calls = new Map<string, number>();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const host = url.includes("googleapis") ? "google" : "openlibrary";
    const call = (calls.get(host) ?? 0) + 1;
    calls.set(host, call);
    return handler(url, call);
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json" },
  });

const olWithCover = () => json({
  docs: [{ title: "Dom Casmurro", author_name: ["Machado de Assis"], cover_i: 123 }],
});

test("Google Books 429 com Open Library ok: candidatos + aviso discreto, sem erro", async () => {
  const restore = mockFetch((url) =>
    url.includes("googleapis") ? json({}, 429) : olWithCover());
  try {
    const { candidates, errors, notices } = await searchCovers("Dom Casmurro", "Machado de Assis");
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]!.source, "Open Library");
    assert.deepEqual(errors, []);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /Google Books limitou as buscas agora/);
    assert.match(notices[0]!, /Open Library/);
  } finally { restore(); }
});

test("429 transitório: retry curto recupera o Google Books", async () => {
  const restore = mockFetch((url, call) => {
    if (url.includes("googleapis")) {
      return call === 1
        ? json({}, 429)
        : json({ items: [{ volumeInfo: {
            title: "Dom Casmurro", authors: ["Machado de Assis"],
            imageLinks: { thumbnail: "http://books.google.com/capa.jpg" },
          } }] });
    }
    return json({ docs: [] });
  });
  try {
    const { candidates, errors, notices } = await searchCovers("Dom Casmurro", "");
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]!.source, "Google Books");
    assert.deepEqual(errors, []);
    assert.deepEqual(notices, []);
  } finally { restore(); }
});

test("todas as fontes falham: aí sim errors, sem notices", async () => {
  const restore = mockFetch((url) =>
    url.includes("googleapis") ? json({}, 429) : json({}, 503));
  try {
    const { candidates, errors, notices } = await searchCovers("Dom Casmurro", "");
    assert.equal(candidates.length, 0);
    assert.equal(errors.length, 2);
    assert.match(errors.join(" "), /Open Library respondeu 503/);
    assert.match(errors.join(" "), /Google Books respondeu 429/);
    assert.deepEqual(notices, []);
  } finally { restore(); }
});

test("Open Library sem capa + Google 429: sem candidatos, mas sem erro assustador", async () => {
  const restore = mockFetch((url) =>
    url.includes("googleapis") ? json({}, 429) : json({ docs: [{ title: "X" }] }));
  try {
    const { candidates, errors, notices } = await searchCovers("Livro Raro", "");
    assert.equal(candidates.length, 0);
    assert.deepEqual(errors, []);
    assert.equal(notices.length, 1);
  } finally { restore(); }
});
