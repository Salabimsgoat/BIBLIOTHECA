import { useCallback, useRef, useState } from "react";
import { ArrowLeft, BookOpen, ShieldCheck, Trash2, Upload } from "lucide-react";
import { titleFromFilename, type LibraryBook } from "../lib/library";
import {
  deleteBookRow, publishBook, updateBookCover, updateBookRow,
  type BookDraft, type SessionProfile,
} from "../lib/supabase";
import type { CoverChoice } from "../lib/covers";
import { CoverPicker } from "./CoverPicker";
import { identifyBook } from "../lib/identify";
import {
  CONFIDENT_SCORE, fetchWorkDescription, searchOpenLibrary, suggestCategory,
  type OpenLibraryMatch,
} from "../lib/openlibrary";
import { r2Configured, R2_PENDING_MESSAGE } from "../lib/r2";

/**
 * Sala do bibliotecário (Supabase): só aparece para admin logado com
 * Discord — e a trava real é o RLS no banco/bucket, não esconder o botão.
 * Upload de PDFs com extração automática (título/autor/páginas/capa via
 * PDF.js), campos editáveis, progresso real e lista com editar/excluir.
 */

interface DraftItem {
  key: string;
  file: File;
  draft: BookDraft;
  /** Metadados do PDF/arquivo, para desfazer a identificação externa. */
  originalDraft: BookDraft;
  extractedCover: string | null;
  cover: CoverChoice;
  status: "lendo" | "pronto" | "enviando" | "publicado" | "erro";
  progress: number;
  error?: string;
  identification:
    | { state: "buscando" }
    | { state: "identificado"; matches: OpenLibraryMatch[]; selected: number }
    | { state: "sem-match"; matches: OpenLibraryMatch[] }
    | { state: "erro"; message: string }
    | { state: "ignorado" };
}

/** Preenche o rascunho a partir de um match da Open Library (editável). */
function applyMatch(base: BookDraft, match: OpenLibraryMatch): BookDraft {
  return {
    ...base,
    title: match.title || base.title,
    author: match.author || base.author,
    year: match.year ?? base.year,
    description: match.description ?? base.description,
    category: suggestCategory(match.subjects, base.category),
    isbn: match.isbn,
    openLibraryWorkKey: match.workKey,
    openLibraryEditionKey: match.editionKey,
  };
}

const inputCls =
  "w-full rounded border border-[var(--border)] bg-black/30 px-3 py-2 text-sm outline-none focus:border-[var(--gold)]";
const btnCls =
  "cursor-pointer rounded border border-[var(--gold)] px-3 py-1.5 text-sm text-[var(--gold)] transition hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40";
const sectionCls = "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]/70 p-4 sm:p-6";

export function SupabaseAdmin({
  profile, books, categories, onCatalogChange, onBack, notify,
}: {
  profile: SessionProfile;
  books: LibraryBook[];
  categories: string[];
  onCatalogChange: () => Promise<void>;
  onBack: () => void;
  notify: (message: string) => void;
}) {
  const [drafts, setDrafts] = useState<DraftItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const editing = books.find((b) => b.id === editingId) ?? books[0];

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const pdfs = Array.from(files).filter(
      (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"),
    );
    if (!pdfs.length) {
      notify("Nenhum PDF entre os arquivos escolhidos.");
      return;
    }
    const { extractPdfMeta } = await import("../lib/pdf");
    for (const file of pdfs) {
      const key = `${file.name}-${file.size}-${Date.now()}-${Math.random()}`;
      const fromFilename = identifyBook(file.name);
      const initialDraft: BookDraft = {
        title: fromFilename.title || titleFromFilename(file.name),
        author: fromFilename.author === "Autor desconhecido" ? "" : fromFilename.author,
        category: categories[0] ?? "Acervo da Comunidade",
        year: fromFilename.year,
      };
      setDrafts((prev) => [...prev, {
        key, file, extractedCover: null, cover: { kind: "none" }, status: "lendo", progress: 0,
        draft: initialDraft,
        originalDraft: initialDraft,
        identification: { state: "buscando" },
      }]);
      try {
        const meta = await extractPdfMeta(file);
        const identified = identifyBook(file.name, {
          description: [meta.title, meta.author].filter(Boolean).join(" — ") || null,
        });
        const baseDraft: BookDraft = {
          title: meta.title ?? identified.title,
          author: meta.author
            ?? (identified.author === "Autor desconhecido" ? "" : identified.author),
          category: categories[0] ?? "Acervo da Comunidade",
          year: identified.year,
          pages: meta.pages,
        };
        setDrafts((prev) => prev.map((d) => d.key === key ? {
          ...d,
          status: "pronto",
          extractedCover: meta.coverDataUrl,
          cover: meta.coverDataUrl
            ? { kind: "extracted", dataUrl: meta.coverDataUrl }
            : { kind: "none" },
          draft: baseDraft,
          originalDraft: baseDraft,
        } : d));

        // Identificação automática na Open Library (não trava o upload).
        try {
          const matches = await searchOpenLibrary(baseDraft.title, baseDraft.author);
          const best = matches[0];
          if (best && best.score >= CONFIDENT_SCORE) {
            const description = best.description
              ?? await fetchWorkDescription(best.workKey);
            const enriched = { ...best, description };
            setDrafts((prev) => prev.map((d) => {
              if (d.key !== key || d.status === "publicado") return d;
              return {
                ...d,
                identification: {
                  state: "identificado",
                  matches: [enriched, ...matches.slice(1)],
                  selected: 0,
                },
                draft: applyMatch(d.originalDraft, enriched),
                cover: enriched.coverUrl
                  ? { kind: "remote", url: enriched.coverUrl }
                  : d.cover,
              };
            }));
          } else {
            setDrafts((prev) => prev.map((d) => d.key === key ? {
              ...d,
              identification: { state: "sem-match", matches },
            } : d));
          }
        } catch (e) {
          setDrafts((prev) => prev.map((d) => d.key === key ? {
            ...d,
            identification: {
              state: "erro",
              message: e instanceof Error ? e.message : "Open Library indisponível.",
            },
          } : d));
        }
      } catch (e) {
        setDrafts((prev) => prev.map((d) => d.key === key ? {
          ...d, status: "erro",
          error: `Não consegui ler este PDF: ${e instanceof Error ? e.message : "erro"}`,
        } : d));
      }
    }
  }, [categories, notify]);

  const patchDraft = (key: string, patch: Partial<BookDraft>) =>
    setDrafts((prev) => prev.map((d) =>
      d.key === key ? { ...d, draft: { ...d.draft, ...patch } } : d));

  const selectMatch = useCallback(async (item: DraftItem, index: number) => {
    if (item.identification.state !== "identificado" &&
        item.identification.state !== "sem-match") return;
    const match = item.identification.matches[index];
    if (!match) return;
    const description = match.description ?? await fetchWorkDescription(match.workKey);
    const enriched = { ...match, description };
    setDrafts((prev) => prev.map((d) => {
      if (d.key !== item.key) return d;
      const matches = d.identification.state === "identificado" ||
        d.identification.state === "sem-match"
        ? d.identification.matches.map((m, i) => (i === index ? enriched : m))
        : [enriched];
      return {
        ...d,
        identification: { state: "identificado", matches, selected: index },
        draft: applyMatch(d.originalDraft, enriched),
        cover: enriched.coverUrl
          ? { kind: "remote", url: enriched.coverUrl }
          : d.extractedCover
            ? { kind: "extracted", dataUrl: d.extractedCover }
            : { kind: "none" },
      };
    }));
  }, []);

  const ignoreIdentification = useCallback((item: DraftItem) => {
    setDrafts((prev) => prev.map((d) => d.key === item.key ? {
      ...d,
      identification: { state: "ignorado" },
      draft: d.originalDraft,
      cover: d.extractedCover
        ? { kind: "extracted", dataUrl: d.extractedCover }
        : { kind: "none" },
    } : d));
  }, []);

  const publish = useCallback(async (item: DraftItem) => {
    setDrafts((prev) => prev.map((d) =>
      d.key === item.key ? { ...d, status: "enviando", progress: 0, error: undefined } : d));
    try {
      const book = await publishBook(
        item.file, item.draft, item.cover,
        profile.discordId ?? profile.userId,
        (percent) => setDrafts((prev) => prev.map((d) =>
          d.key === item.key ? { ...d, progress: percent } : d)),
      );
      setDrafts((prev) => prev.map((d) =>
        d.key === item.key ? { ...d, status: "publicado", progress: 100 } : d));
      notify(`“${book.title}” entrou para o acervo.`);
      await onCatalogChange();
    } catch (e) {
      setDrafts((prev) => prev.map((d) => d.key === item.key ? {
        ...d, status: "erro",
        error: e instanceof Error ? e.message : "Falha ao publicar.",
      } : d));
    }
  }, [notify, onCatalogChange, profile]);

  const publishAll = useCallback(async () => {
    for (const item of drafts.filter((d) => d.status === "pronto" || d.status === "erro")) {
      await publish(item);
    }
  }, [drafts, publish]);

  const saveEdit = useCallback(async (book: LibraryBook, patch: Partial<BookDraft>) => {
    setBusy(`edit-${book.id}`);
    try {
      await updateBookRow(book.id, patch);
      await onCatalogChange();
    } catch (e) {
      notify(e instanceof Error ? e.message : "Não consegui salvar.");
    } finally {
      setBusy(null);
    }
  }, [notify, onCatalogChange]);

  const remove = useCallback(async (book: LibraryBook) => {
    if (!window.confirm(`Excluir “${book.title}” do acervo e apagar o PDF do banco?`)) return;
    setBusy(`del-${book.id}`);
    try {
      await deleteBookRow(book);
      notify(`“${book.title}” foi excluído do acervo.`);
      await onCatalogChange();
    } catch (e) {
      notify(e instanceof Error ? e.message : "Não consegui excluir.");
    } finally {
      setBusy(null);
    }
  }, [notify, onCatalogChange]);

  const readyCount = drafts.filter((d) => d.status === "pronto").length;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-4 py-6 sm:py-10">
        <button type="button" onClick={onBack}
          className="mb-6 flex cursor-pointer items-center gap-2 text-sm text-[var(--gold)] opacity-80 transition hover:opacity-100">
          <ArrowLeft className="size-4" /> Voltar à estante
        </button>
        <header className="mb-8 text-center">
          <p className="text-xs tracking-[0.4em] text-[var(--gold)] uppercase">Sala do Bibliotecário</p>
          <h1 className="mt-2 font-display text-3xl tracking-[0.12em] sm:text-4xl">ADMINISTRAÇÃO</h1>
          <p className="mx-auto mt-3 flex max-w-2xl items-center justify-center gap-2 text-sm opacity-80">
            <ShieldCheck className="size-4 shrink-0 text-[var(--gold)]" />
            Logado como {profile.displayName} (Discord{profile.discordId ? ` ${profile.discordId}` : ""}) —
            admin no banco. Os PDFs vão para o Cloudflare R2 privado (via Worker assinador);
            a comunidade lê com login Discord, em ordem alfabética.
          </p>
        </header>

        <div className="grid gap-6">
          {!r2Configured ? (
            <p role="alert" className="rounded border border-[var(--gold)] bg-[var(--surface)]/80 px-4 py-3 text-sm">
              <strong className="text-[var(--gold)]">Upload aguardando o R2.</strong>{" "}
              {R2_PENDING_MESSAGE} Você já é admin no banco; falta só conectar o
              armazenamento para publicar livros — nada é upado pela metade.
            </p>
          ) : null}
          <section className={sectionCls}>
            <h2 className="mb-4 flex items-center gap-2 font-display text-base tracking-[0.18em] text-[var(--gold)] uppercase">
              <Upload className="size-5" /> Upar livros para o acervo
            </h2>
            <div
              role="button" tabIndex={0}
              aria-label="Arraste PDFs ou clique para selecionar"
              onClick={() => fileInput.current?.click()}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") fileInput.current?.click(); }}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void addFiles(e.dataTransfer.files);
              }}
              className={`cursor-pointer rounded border-2 border-dashed px-4 py-10 text-center transition ${
                dragging ? "border-[var(--gold)] bg-[var(--gold)]/10" : "border-[var(--border)] hover:border-[var(--gold)]"
              }`}
            >
              <Upload className="mx-auto size-8 text-[var(--gold)]" />
              <p className="mt-3 font-display tracking-widest">ARRASTE OS PDFs PARA CÁ</p>
              <p className="mt-1 text-sm opacity-70">
                ou clique para selecionar · título, autor, páginas e capa são lidos do PDF,
                você confere e publica
              </p>
              <input ref={fileInput} type="file" accept="application/pdf" multiple className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) void addFiles(e.target.files);
                  e.target.value = "";
                }} />
            </div>

            {drafts.length ? (
              <div className="mt-5 grid gap-4">
                {drafts.map((item) => (
                  <article key={item.key} className="rounded border border-[var(--border)] bg-black/25 p-4">
                    <div>
                      <div className="min-w-0">
                        <p className="truncate text-sm opacity-70">
                          {item.file.name} · {(item.file.size / 1024 / 1024).toFixed(1)} MB
                          {item.draft.pages ? ` · ${item.draft.pages} págs.` : ""}
                        </p>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <label className="text-sm">Título
                            <input className={inputCls} value={item.draft.title}
                              disabled={item.status === "enviando" || item.status === "publicado"}
                              onChange={(e) => patchDraft(item.key, { title: e.target.value })} /></label>
                          <label className="text-sm">Autor
                            <input className={inputCls} value={item.draft.author}
                              placeholder="Autor desconhecido"
                              disabled={item.status === "enviando" || item.status === "publicado"}
                              onChange={(e) => patchDraft(item.key, { author: e.target.value })} /></label>
                          <label className="text-sm">Categoria
                            <input className={inputCls} value={item.draft.category}
                              list="bibliotheca-categorias"
                              disabled={item.status === "enviando" || item.status === "publicado"}
                              onChange={(e) => patchDraft(item.key, { category: e.target.value })} /></label>
                          <label className="text-sm">Ano
                            <input className={inputCls} type="number" value={item.draft.year ?? ""}
                              disabled={item.status === "enviando" || item.status === "publicado"}
                              onChange={(e) => patchDraft(item.key, {
                                year: parseInt(e.target.value, 10) || undefined,
                              })} /></label>
                          <label className="text-sm sm:col-span-2">Descrição
                            <textarea className={inputCls} rows={2} value={item.draft.description ?? ""}
                              disabled={item.status === "enviando" || item.status === "publicado"}
                              onChange={(e) => patchDraft(item.key, { description: e.target.value })} /></label>
                        </div>
                      </div>
                      <IdentificationBlock
                        item={item}
                        onSelect={(index) => void selectMatch(item, index)}
                        onIgnore={() => ignoreIdentification(item)}
                      />
                      <div className="mt-3">
                        <CoverPicker
                          title={item.draft.title}
                          author={item.draft.author}
                          extractedDataUrl={item.extractedCover}
                          choice={item.cover}
                          disabled={item.status === "enviando" || item.status === "publicado" || item.status === "lendo"}
                          onChange={(cover) => setDrafts((prev) => prev.map((d) =>
                            d.key === item.key ? { ...d, cover } : d))}
                        />
                      </div>
                    </div>
                    {item.status === "enviando" ? (
                      <div className="mt-3" role="progressbar" aria-valuenow={item.progress}
                        aria-valuemin={0} aria-valuemax={100} aria-label="Progresso do upload">
                        <div className="h-2 w-full rounded bg-white/10">
                          <div className="h-full rounded bg-[var(--gold)] transition-all"
                            style={{ width: `${item.progress}%` }} />
                        </div>
                        <p className="mt-1 text-xs opacity-70">Enviando… {item.progress}%</p>
                      </div>
                    ) : null}
                    {item.error ? (
                      <p role="alert" className="mt-3 rounded border border-red-900 bg-red-950/30 px-3 py-2 text-sm text-red-200">
                        {item.error}
                      </p>
                    ) : null}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {item.status === "lendo" ? (
                        <span className="text-sm opacity-70">Lendo o PDF…</span>
                      ) : item.status === "publicado" ? (
                        <span className="text-sm text-[var(--gold)]">Publicado no acervo ✓</span>
                      ) : (
                        <button type="button" className={btnCls}
                          disabled={item.status === "enviando"}
                          onClick={() => void publish(item)}>
                          {item.status === "erro" ? "Tentar de novo" : "Publicar no acervo"}
                        </button>
                      )}
                      {item.status !== "enviando" && item.status !== "publicado" ? (
                        <button type="button"
                          className="cursor-pointer rounded border border-[var(--border)] px-3 py-1.5 text-sm opacity-80 transition hover:opacity-100"
                          onClick={() => setDrafts((prev) => prev.filter((d) => d.key !== item.key))}>
                          Descartar
                        </button>
                      ) : null}
                    </div>
                  </article>
                ))}
                {readyCount > 1 ? (
                  <button type="button" className={`${btnCls} justify-self-start`}
                    onClick={() => void publishAll()}>
                    Publicar todos os {readyCount} prontos
                  </button>
                ) : null}
              </div>
            ) : null}
            <datalist id="bibliotheca-categorias">
              {categories.map((c) => <option key={c} value={c} />)}
            </datalist>
          </section>

          <section className={sectionCls}>
            <h2 className="mb-4 flex items-center gap-2 font-display text-base tracking-[0.18em] text-[var(--gold)] uppercase">
              <BookOpen className="size-5" /> Livros no acervo ({books.length})
            </h2>
            {books.length === 0 ? (
              <p className="text-sm opacity-75">
                A estante ainda está vazia. Upe os primeiros PDFs acima — eles aparecem para
                toda a comunidade logada, identificados e em ordem alfabética.
              </p>
            ) : editing ? (
              <div className="grid gap-3">
                <label className="text-sm">
                  <span className="mb-1 block opacity-70">Editar volume</span>
                  <select className={inputCls} value={editing.id}
                    onChange={(e) => setEditingId(e.target.value)}>
                    {books.map((b) => (
                      <option key={b.id} value={b.id}>{b.title} — {b.author}</option>
                    ))}
                  </select>
                </label>
                <EditForm
                  key={editing.id}
                  book={editing}
                  categories={categories}
                  busy={busy === `edit-${editing.id}`}
                  onSave={(patch) => void saveEdit(editing, patch)}
                />
                <EditCover
                  key={`cover-${editing.id}`}
                  book={editing}
                  busy={busy === `cover-${editing.id}`}
                  onApply={async (cover) => {
                    setBusy(`cover-${editing.id}`);
                    try {
                      await updateBookCover(editing, cover);
                      notify(`Capa de “${editing.title}” atualizada.`);
                      await onCatalogChange();
                    } catch (e) {
                      notify(e instanceof Error ? e.message : "Não consegui trocar a capa.");
                    } finally {
                      setBusy(null);
                    }
                  }}
                />
                <div>
                  <button type="button"
                    className="flex cursor-pointer items-center gap-1.5 rounded border border-red-900 px-3 py-1.5 text-sm text-red-300 transition hover:bg-red-950/40 disabled:opacity-40"
                    disabled={busy === `del-${editing.id}`}
                    onClick={() => void remove(editing)}>
                    <Trash2 className="size-4" /> Excluir livro e PDF do banco
                  </button>
                </div>
                <ul className="mt-2 grid gap-1 text-sm">
                  {books.map((b) => (
                    <li key={b.id} className="flex items-center justify-between gap-3 py-1">
                      <span className="min-w-0 truncate">
                        {b.title} <span className="opacity-60">— {b.author} · {b.category}</span>
                      </span>
                      <button type="button" className={btnCls} onClick={() => setEditingId(b.id)}>
                        Editar
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}

function EditForm({
  book, categories, busy, onSave,
}: {
  book: LibraryBook;
  categories: string[];
  busy: boolean;
  onSave: (patch: Partial<BookDraft>) => void;
}) {
  const [draft, setDraft] = useState<BookDraft>({
    title: book.title,
    author: book.author,
    category: book.category,
    year: book.year,
    description: book.description,
    pages: book.pages,
  });
  const patch = (p: Partial<BookDraft>) => setDraft((d) => ({ ...d, ...p }));
  return (
    <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); onSave(draft); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Título
          <input className={inputCls} value={draft.title}
            onChange={(e) => patch({ title: e.target.value })} /></label>
        <label className="text-sm">Autor
          <input className={inputCls} value={draft.author}
            onChange={(e) => patch({ author: e.target.value })} /></label>
        <label className="text-sm">Categoria
          <input className={inputCls} value={draft.category} list="bibliotheca-categorias"
            onChange={(e) => patch({ category: e.target.value })} /></label>
        <label className="text-sm">Ano
          <input className={inputCls} type="number" value={draft.year ?? ""}
            onChange={(e) => patch({ year: parseInt(e.target.value, 10) || undefined })} /></label>
        <label className="text-sm sm:col-span-2">Descrição
          <textarea className={inputCls} rows={2} value={draft.description ?? ""}
            onChange={(e) => patch({ description: e.target.value })} /></label>
      </div>
      <div>
        <button type="submit" className={btnCls} disabled={busy}>
          {busy ? "Salvando…" : "Salvar alterações"}
        </button>
        <span className="ml-3 text-xs opacity-60">
          Categorias existentes: {categories.join(", ")}
        </span>
      </div>
    </form>
  );
}

function EditCover({
  book, busy, onApply,
}: {
  book: LibraryBook;
  busy: boolean;
  onApply: (cover: CoverChoice) => Promise<void>;
}) {
  const [choice, setChoice] = useState<CoverChoice>(
    book.coverImage ? { kind: "remote", url: book.coverImage } : { kind: "none" },
  );
  return (
    <div>
      <CoverPicker
        title={book.title}
        author={book.author}
        extractedDataUrl={null}
        choice={choice}
        disabled={busy}
        onChange={setChoice}
      />
      <button type="button" className={`${btnCls} mt-2`} disabled={busy}
        onClick={() => void onApply(choice)}>
        {busy ? "Importando capa…" : "Aplicar capa escolhida"}
      </button>
      <span className="ml-3 text-xs opacity-60">
        A capa atual aparece na prévia; buscar na internet importa a imagem para o R2.
      </span>
    </div>
  );
}

function IdentificationBlock({
  item, onSelect, onIgnore,
}: {
  item: DraftItem;
  onSelect: (index: number) => void;
  onIgnore: () => void;
}) {
  const id = item.identification;
  if (id.state === "buscando") {
    return (
      <p className="mt-3 text-xs opacity-65" role="status">
        Identificando na Open Library…
      </p>
    );
  }
  if (id.state === "ignorado") return null;
  if (id.state === "erro") {
    return (
      <p className="mt-3 text-xs opacity-65" role="status">
        Open Library não respondeu ({id.message}) — ficam os metadados do
        PDF/arquivo e a capa extraída. O upload não trava por isso.
      </p>
    );
  }
  const matches = id.matches;
  const selected = id.state === "identificado" ? id.selected : -1;
  return (
    <div className="mt-3 rounded border border-[var(--border)] bg-black/20 p-3 text-sm">
      {id.state === "identificado" ? (
        <p>
          <span className="text-[var(--gold)]">Identificado via Open Library</span>
          <span className="opacity-70">
            {" "}— título, autor, ano, sinopse e capa pré-preenchidos. Confira e
            edite o que quiser antes de publicar.
          </span>
        </p>
      ) : (
        <p className="opacity-80">
          Sem match confiável na Open Library — mantive os metadados do
          PDF/arquivo e a capa extraída.
          {matches.length ? " Se algum resultado abaixo for o livro, clique nele:" : ""}
        </p>
      )}
      {matches.length > 1 || id.state === "sem-match" ? (
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {matches.slice(0, 6).map((match, index) => (
            <button key={`${match.workKey}-${index}`} type="button"
              aria-pressed={index === selected}
              onClick={() => onSelect(index)}
              className={`flex w-44 shrink-0 cursor-pointer gap-2 rounded border p-2 text-left transition ${
                index === selected
                  ? "border-[var(--gold)] bg-[var(--gold)]/10"
                  : "border-[var(--border)] hover:border-[var(--gold)]"
              }`}>
              {match.coverThumbUrl ? (
                <img src={match.coverThumbUrl} alt="" loading="lazy"
                  className="h-16 w-11 shrink-0 rounded object-cover" />
              ) : (
                <span className="flex h-16 w-11 shrink-0 items-center justify-center rounded bg-[var(--surface)]">
                  <BookOpen className="size-4 text-[var(--gold)]" />
                </span>
              )}
              <span className="min-w-0 text-xs">
                <span className="block truncate font-medium">{match.title}</span>
                <span className="block truncate opacity-70">{match.author}</span>
                <span className="block opacity-55">
                  {match.year ?? ""} · {Math.round(match.score * 100)}% match
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {id.state === "identificado" ? (
        <button type="button" onClick={onIgnore}
          className="mt-2 cursor-pointer text-xs opacity-70 underline-offset-4 transition hover:text-[var(--gold)] hover:underline">
          Ignorar identificação e voltar aos metadados do PDF
        </button>
      ) : null}
    </div>
  );
}
