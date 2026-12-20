import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark, ChevronLeft, ChevronRight, List, Maximize, Minimize, Search,
  Volume2, VolumeX, X, ZoomIn, ZoomOut,
} from "lucide-react";
import type { LibraryBook } from "../lib/library";
import { openPdf, type PdfDocument } from "../lib/pdf";
import { flipDurationMs, flipTarget, leafPages } from "./flip-motion";
import { OPEN_TIMEOUTS, friendlyOpenError, withTimeout } from "./open-volume";

/**
 * Leitor PDF real (PDF.js) com virada de página própria em CSS 3D.
 * - Renderização sob demanda: só as páginas visíveis (+ próxima dupla, oculta).
 * - Duas páginas no desktop, uma no celular em retrato.
 * - Zoom, busca no texto, sumário (outline do PDF), marcadores, tela cheia,
 *   progresso, continuar da última página, teclado/touch/mouse e som de
 *   papel sintetizado (opcional, sem arquivo externo).
 * Nota: o "SdFlip" citado no pedido não tem licença open source verificável;
 * por isso o flip é implementação própria — ver README.
 */

interface OutlineItem { title: string; page: number | null; depth: number }
interface SearchHit { page: number; snippet: string }

function spreadStart(page: number): number {
  if (page <= 1) return 1;
  return page % 2 === 0 ? page : page - 1;
}

function PageCanvas({ doc, page, width }: { doc: PdfDocument; page: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<unknown> } | null = null;
    (async () => {
      try {
        const pdfPage = await doc.getPage(page);
        if (cancelled || !ref.current) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const scale = (width / base.width) * dpr;
        const viewport = pdfPage.getViewport({ scale });
        const canvas = ref.current;
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        renderTask = pdfPage.render({ canvas, canvasContext: ctx, viewport });
        await renderTask.promise;
        pdfPage.cleanup();
      } catch (e) {
        // Cancelamento ao virar a página é normal; o resto não pode virar
        // página em branco muda — mostra aviso com nova tentativa.
        const name = e instanceof Error ? e.name : "";
        if (!cancelled && name !== "RenderingCancelledException") setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, page, width, retry]);
  if (failed) {
    return (
      <button type="button" onClick={() => { setFailed(false); setRetry((r) => r + 1); }}
        style={{ width, height: width / 0.707 }}
        className="flex cursor-pointer items-center justify-center bg-[#f7f0dd] px-4 text-center text-sm text-[#55452f]">
        Esta página não renderizou. Toque para tentar de novo.
      </button>
    );
  }
  return <canvas ref={ref} style={{ width }} className="block h-auto bg-[#f7f0dd]" />;
}

function paperSound(flipMs = 880) {
  try {
    const ctx = new AudioContext();
    const duration = Math.max(0.18, (flipMs / 1000) * 0.82);
    const buffer = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / data.length) * Math.PI);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 0.9;
    // o chiado acompanha a folha: sobe ao levantar, cai no pouso
    filter.frequency.setValueAtTime(750, ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(1900, ctx.currentTime + duration * 0.45);
    filter.frequency.exponentialRampToValueAtTime(620, ctx.currentTime + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + duration * 0.35);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
    source.connect(filter).connect(gain).connect(ctx.destination);
    source.start();
    source.onended = () => void ctx.close();
  } catch { /* áudio indisponível */ }
}

export function PdfReader({
  book, loadData, initialPage, bookmarks, onToggleBookmark, onProgress, onClose,
}: {
  book: LibraryBook;
  loadData: () => Promise<ArrayBuffer>;
  initialPage: number;
  bookmarks: number[];
  onToggleBookmark: (page: number) => void;
  onProgress: (page: number, total: number) => void;
  onClose: () => void;
}) {
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState(0.707);
  const [stage, setStage] = useState({ w: 900, h: 600 });
  const [panel, setPanel] = useState<"none" | "outline" | "search" | "marks">("none");
  const [outline, setOutline] = useState<OutlineItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [sound, setSound] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [immersive, setImmersive] = useState(false); // fallback sem Fullscreen API
  const [fullscreenNote, setFullscreenNote] = useState<string | null>(null);
  const [flip, setFlip] = useState<{ dir: 1 | -1; front: number; back: number | null; key: number; duration: number } | null>(null);
  const [pageInput, setPageInput] = useState("1");
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const loadRef = useRef(loadData);
  loadRef.current = loadData;
  const touchX = useRef<number | null>(null);
  const searchCancel = useRef(0);
  const flipBusy = useRef(false);
  const flipQueue = useRef<Array<1 | -1>>([]);
  const flipTimer = useRef<number | null>(null);
  const liveRef = useRef({ page: 1, spread: false, total: 0, sound: false, doc: false });

  const spread = stage.w >= 820;
  const visiblePages = useMemo(() => {
    if (!spread) return [page];
    if (page === 1) return [1];
    return page + 1 <= total ? [page, page + 1] : [page];
  }, [page, spread, total]);

  /* abertura do documento */
  useEffect(() => {
    let cancelled = false;
    let loaded: PdfDocument | null = null;
    setDoc(null); setError(null); setOutline(null); setHits([]); setSlow(false);
    const slowTimer = window.setTimeout(() => setSlow(true), OPEN_TIMEOUTS.slowNotice);
    (async () => {
      try {
        const data = await withTimeout(
          loadRef.current(), OPEN_TIMEOUTS.download, "baixar o PDF",
        );
        if (cancelled) return;
        loaded = await withTimeout(openPdf(data), OPEN_TIMEOUTS.parse, "abrir o PDF");
        if (cancelled) { await loaded.loadingTask.destroy(); return; }
        const first = await loaded.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        setAspect(vp.width / vp.height);
        setTotal(loaded.numPages);
        const start = Math.min(Math.max(initialPage || 1, 1), loaded.numPages);
        setPage(window.innerWidth >= 820 ? spreadStart(start) : start);
        setDoc(loaded);
      } catch (e) {
        if (!cancelled) setError(friendlyOpenError(e));
      } finally {
        window.clearTimeout(slowTimer);
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
      if (loaded) void loaded.loadingTask.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, attempt]);

  /* medir o palco */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setStage({ w: el.clientWidth, h: el.clientHeight });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  /* normalizar página ao alternar spread */
  useEffect(() => {
    if (spread) setPage((p) => spreadStart(p));
  }, [spread]);

  useEffect(() => {
    setPageInput(String(page));
    if (total > 0) onProgress(page, total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, total]);

  liveRef.current = { page, spread, total, sound, doc: !!doc };

  const goTo = useCallback((target: number) => {
    flipQueue.current = [];
    if (flipTimer.current) window.clearTimeout(flipTimer.current);
    flipBusy.current = false;
    setFlip(null);
    const clamped = Math.min(Math.max(target, 1), Math.max(total, 1));
    setPage(spread ? spreadStart(clamped) : clamped);
  }, [spread, total]);

  const turn = useCallback((dir: 1 | -1) => {
    if (!liveRef.current.doc) return;
    if (flipBusy.current) {
      // rajada de cliques: enfileira (com teto) e acelera as próximas
      if (flipQueue.current.length < 8) flipQueue.current.push(dir);
      return;
    }
    const start = (d: 1 | -1, queuedAhead: number) => {
      const live = liveRef.current;
      const target = flipTarget(d, live.page, live.spread);
      if (target < 1 || target > live.total) {
        const next = flipQueue.current.shift();
        if (next) start(next, flipQueue.current.length);
        return;
      }
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const duration = flipDurationMs(queuedAhead, reduced);
      const leaf = leafPages(d, live.page, target, live.spread, live.total);
      flipBusy.current = true;
      setFlip({ dir: d, front: leaf.front, back: leaf.back, key: Date.now() + Math.random(), duration });
      if (live.sound && !reduced) paperSound(duration);
      const landed = live.spread ? spreadStart(target) : target;
      liveRef.current = { ...live, page: landed };
      setPage(landed);
      flipTimer.current = window.setTimeout(() => {
        flipBusy.current = false;
        setFlip(null);
        const next = flipQueue.current.shift();
        if (next) start(next, flipQueue.current.length + 1);
      }, duration + 40);
    };
    start(dir, 0);
  }, []);

  /* teclado */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      else if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); turn(1); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); turn(-1); }
      else if (e.key === "Home") goTo(1);
      else if (e.key === "End") goTo(total);
      else if (e.key === "+" || e.key === "=") setZoom((z) => Math.min(2.5, z + 0.15));
      else if (e.key === "-") setZoom((z) => Math.max(0.6, z - 0.15));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [turn, goTo, total, onClose]);

  /* sumário */
  const openOutline = useCallback(async () => {
    setPanel(panel === "outline" ? "none" : "outline");
    if (!doc || outline) return;
    try {
      const raw = await doc.getOutline();
      const items: OutlineItem[] = [];
      const walk = async (nodes: NonNullable<typeof raw>, depth: number) => {
        for (const node of nodes) {
          let pageNum: number | null = null;
          try {
            const dest = typeof node.dest === "string"
              ? await doc.getDestination(node.dest)
              : node.dest;
            if (dest && dest[0]) pageNum = (await doc.getPageIndex(dest[0])) + 1;
          } catch { /* destino inválido */ }
          items.push({ title: node.title, page: pageNum, depth });
          if (node.items?.length) await walk(node.items, depth + 1);
        }
      };
      if (raw) await walk(raw, 0);
      setOutline(items);
    } catch {
      setOutline([]);
    }
  }, [doc, outline, panel]);

  /* busca no texto (página a página, cancelável) */
  const runSearch = useCallback(async () => {
    if (!doc || !query.trim()) return;
    const token = ++searchCancel.current;
    setSearching(true);
    setHits([]);
    const needle = query.trim().toLowerCase();
    const found: SearchHit[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      if (searchCancel.current !== token) return;
      try {
        const pdfPage = await doc.getPage(p);
        const text = await pdfPage.getTextContent();
        const joined = text.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ");
        const idx = joined.toLowerCase().indexOf(needle);
        if (idx >= 0) {
          found.push({
            page: p,
            snippet: `…${joined.slice(Math.max(0, idx - 45), idx + needle.length + 45)}…`,
          });
          if (found.length % 10 === 0) setHits([...found]);
          if (found.length >= 200) break;
        }
        pdfPage.cleanup();
      } catch { /* página sem texto */ }
    }
    if (searchCancel.current === token) {
      setHits(found);
      setSearching(false);
    }
  }, [doc, query]);

  const toggleFullscreen = useCallback(async () => {
    const el = rootRef.current as (HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    }) | null;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (el?.requestFullscreen) {
        await el.requestFullscreen();
        return;
      }
      if (el?.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
        return;
      }
      throw new Error("sem Fullscreen API");
    } catch {
      // iPhone Safari e afins não têm fullscreen de elemento: modo imersivo
      // honesto (leitor ocupando a tela toda do site), sem fingir o nativo.
      setImmersive((value) => {
        const next = !value;
        setFullscreenNote(next
          ? "Este navegador não permite tela cheia de verdade; o leitor ocupou a tela do site."
          : null);
        return next;
      });
    }
  }, []);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  const pageWidth = Math.max(
    220,
    Math.min((stage.w / (spread ? 2 : 1)) * 0.94, stage.h * aspect * 0.96) * zoom,
  );
  const progress = total ? Math.round(((page) / total) * 100) : 0;
  const isMarked = bookmarks.includes(page);
  const prefetchPages = useMemo(() => {
    if (!doc) return [];
    const next = spread ? (page === 1 ? [2, 3] : [page + 2, page + 3]) : [page + 1];
    return next.filter((p) => p >= 1 && p <= total);
  }, [doc, page, spread, total]);

  const iconBtn =
    "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text)] opacity-80 transition hover:bg-white/10 hover:opacity-100";

  return (
    <div ref={rootRef}
      className={`flex h-full min-h-0 flex-col bg-[var(--bg)] text-[var(--text)] ${
        immersive ? "fixed inset-0 z-[60] h-dvh" : ""
      }`}>
      {/* barra superior */}
      <header className="flex items-center gap-1 border-b border-[var(--border)] px-2 py-2 sm:gap-2 sm:px-4">
        <button type="button" className={iconBtn} onClick={onClose} aria-label="Fechar e devolver à estante">
          <X className="size-5" />
        </button>
        <div className="min-w-0 flex-1 px-1">
          <p className="truncate font-display text-[clamp(0.8rem,2vw,0.95rem)] tracking-wide">{book.title}</p>
          <p className="truncate text-xs opacity-60">{book.author}</p>
        </div>
        <button type="button" className={iconBtn} onClick={() => void openOutline()} aria-label="Sumário">
          <List className="size-5" />
        </button>
        <button type="button" className={iconBtn} aria-label="Buscar no livro"
          onClick={() => setPanel(panel === "search" ? "none" : "search")}>
          <Search className="size-5" />
        </button>
        <button type="button" className={iconBtn} aria-label="Marcadores"
          onClick={() => setPanel(panel === "marks" ? "none" : "marks")}>
          <Bookmark className="size-5" fill={isMarked ? "currentColor" : "none"} />
        </button>
        <button type="button" className={`${iconBtn} hidden sm:flex`} aria-label="Diminuir zoom"
          onClick={() => setZoom((z) => Math.max(0.6, z - 0.15))}>
          <ZoomOut className="size-5" />
        </button>
        <span className="hidden w-11 text-center text-xs opacity-70 sm:block">{Math.round(zoom * 100)}%</span>
        <button type="button" className={`${iconBtn} hidden sm:flex`} aria-label="Aumentar zoom"
          onClick={() => setZoom((z) => Math.min(2.5, z + 0.15))}>
          <ZoomIn className="size-5" />
        </button>
        <button type="button" className={`${iconBtn} hidden sm:flex`}
          aria-label={sound ? "Desligar som de papel" : "Ligar som de papel"}
          onClick={() => setSound((s) => !s)}>
          {sound ? <Volume2 className="size-5" /> : <VolumeX className="size-5" />}
        </button>
        <button type="button"
          className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--gold)] px-2.5 py-1.5 text-xs tracking-wide text-[var(--gold)] transition hover:bg-[var(--gold)]/10"
          aria-label={isFullscreen || immersive ? "Sair da tela cheia" : "Tela cheia"}
          aria-pressed={isFullscreen || immersive}
          title={isFullscreen || immersive ? "Sair da tela cheia" : "Tela cheia"}
          onClick={() => void toggleFullscreen()}>
          {isFullscreen || immersive ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
          <span className="hidden sm:inline">{isFullscreen || immersive ? "Sair" : "Tela cheia"}</span>
        </button>
      </header>

      {fullscreenNote ? (
        <p role="status" className="border-b border-[var(--border)] px-4 py-1.5 text-center text-xs opacity-75">
          {fullscreenNote}
        </p>
      ) : null}
      <div className="relative flex min-h-0 flex-1">
        {/* painel lateral: sumário / busca / marcadores */}
        {panel !== "none" ? (
          <aside className="absolute inset-y-0 left-0 z-30 flex w-72 max-w-[85vw] flex-col border-r border-[var(--border)] bg-[var(--surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <h3 className="font-display text-sm tracking-widest text-[var(--gold)] uppercase">
                {panel === "outline" ? "Sumário" : panel === "search" ? "Buscar no texto" : "Marcadores"}
              </h3>
              <button type="button" className={iconBtn} onClick={() => setPanel("none")} aria-label="Fechar painel">
                <X className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 text-sm">
              {panel === "outline" ? (
                outline === null ? <p className="opacity-60">Lendo o sumário…</p>
                : outline.length === 0 ? <p className="opacity-60">Este PDF não traz sumário embutido.</p>
                : outline.map((item, i) => (
                  <button key={i} type="button" disabled={!item.page}
                    onClick={() => { if (item.page) { goTo(item.page); setPanel("none"); } }}
                    className="block w-full cursor-pointer rounded px-2 py-1.5 text-left transition hover:bg-white/5 disabled:opacity-40"
                    style={{ paddingLeft: 8 + item.depth * 14 }}>
                    {item.title}
                    {item.page ? <span className="float-right opacity-50">{item.page}</span> : null}
                  </button>
                ))
              ) : null}
              {panel === "search" ? (
                <div>
                  <form onSubmit={(e) => { e.preventDefault(); void runSearch(); }} className="flex gap-2">
                    <input value={query} onChange={(e) => setQuery(e.target.value)}
                      placeholder="Palavra ou trecho…"
                      className="min-w-0 flex-1 rounded border border-[var(--border)] bg-black/30 px-2 py-1.5 outline-none focus:border-[var(--gold)]" />
                    <button type="submit" className="cursor-pointer rounded border border-[var(--gold)] px-3 text-[var(--gold)]">
                      Buscar
                    </button>
                  </form>
                  {searching ? <p className="mt-3 opacity-60">Procurando página a página…</p> : null}
                  {!searching && hits.length === 0 && query ? (
                    <p className="mt-3 opacity-60">Nenhum resultado (ou ainda não buscou).</p>
                  ) : null}
                  {hits.map((hit, i) => (
                    <button key={i} type="button"
                      onClick={() => { goTo(hit.page); setPanel("none"); }}
                      className="mt-2 block w-full cursor-pointer rounded border border-[var(--border)] px-2 py-2 text-left transition hover:bg-white/5">
                      <span className="text-[var(--gold)]">Página {hit.page}</span>
                      <span className="mt-1 block text-xs opacity-70">{hit.snippet}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {panel === "marks" ? (
                <div>
                  <button type="button" onClick={() => onToggleBookmark(page)}
                    className="w-full cursor-pointer rounded border border-[var(--gold)] px-3 py-2 text-[var(--gold)] transition hover:bg-white/5">
                    {isMarked ? `Remover marcador da página ${page}` : `Marcar página ${page}`}
                  </button>
                  {bookmarks.length === 0 ? (
                    <p className="mt-3 opacity-60">Nenhum marcador ainda.</p>
                  ) : [...bookmarks].sort((a, b) => a - b).map((p) => (
                    <button key={p} type="button"
                      onClick={() => { goTo(p); setPanel("none"); }}
                      className="mt-2 block w-full cursor-pointer rounded px-2 py-1.5 text-left transition hover:bg-white/5">
                      <Bookmark className="mr-2 inline size-4 text-[var(--gold)]" fill="currentColor" />
                      Página {p}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </aside>
        ) : null}

        {/* palco das páginas */}
        <div
          ref={stageRef}
          className="reader-stage relative flex min-w-0 flex-1 items-center justify-center overflow-auto p-3 sm:p-6"
          onTouchStart={(e) => { touchX.current = e.touches[0]?.clientX ?? null; }}
          onTouchEnd={(e) => {
            const start = touchX.current;
            const end = e.changedTouches[0]?.clientX;
            touchX.current = null;
            if (start === null || end === undefined) return;
            if (start - end > 55) turn(1);
            else if (end - start > 55) turn(-1);
          }}
        >
          {error ? (
            <div role="alert" className="max-w-md text-center">
              <p className="font-display text-lg text-[var(--gold)]">Não foi possível abrir este volume</p>
              <p className="mt-2 text-sm opacity-70">{error}</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => setAttempt((a) => a + 1)}
                  className="cursor-pointer rounded border border-[var(--gold)] bg-[var(--gold)]/10 px-4 py-2 text-[var(--gold)]">
                  Tentar de novo
                </button>
                <button type="button" onClick={onClose}
                  className="cursor-pointer rounded border border-[var(--border)] px-4 py-2">
                  Voltar à estante
                </button>
              </div>
            </div>
          ) : !doc ? (
            <div role="status" className="max-w-md text-center">
              <p className="animate-pulse font-display text-lg tracking-widest text-[var(--gold)]">
                Abrindo volume…
              </p>
              <p className="mt-2 text-sm opacity-70">
                {slow
                  ? "Está demorando mais que o normal — PDF pesado ou conexão lenta. Se passar de um minuto, interrompo e ofereço nova tentativa."
                  : "Baixando o PDF do acervo e preparando as páginas."}
              </p>
              <button type="button" onClick={onClose}
                className="mt-4 cursor-pointer rounded border border-[var(--border)] px-4 py-2 text-sm">
                Voltar à estante
              </button>
            </div>
          ) : (
            <div className="relative flex items-start justify-center"
              style={{ perspective: "2200px" }}>
              {/* lombada / sombra central */}
              {spread && visiblePages.length === 2 ? (
                <div className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-10 -translate-x-1/2 bg-gradient-to-r from-transparent via-black/35 to-transparent" />
              ) : null}
              {visiblePages.map((p) => (
                <div key={p} className="shadow-[0_24px_60px_rgba(0,0,0,0.65)]">
                  <PageCanvas doc={doc} page={p} width={pageWidth} />
                </div>
              ))}
              {/* sombra projetada + folha virando (frente e verso) */}
              {flip ? (
                <>
                  <div key={`cast-${flip.key}`} aria-hidden
                    className={`flip-cast z-[15] ${flip.dir > 0 ? "flip-cast-next" : "flip-cast-prev"}`}
                    style={{
                      width: pageWidth,
                      left: spread && visiblePages.length === 2
                        ? (flip.dir > 0 ? 0 : pageWidth)
                        : 0,
                      animationDuration: `${flip.duration}ms`,
                    }} />
                  <div key={flip.key} aria-hidden
                    className={`flip-leaf pointer-events-none absolute top-0 z-20 shadow-[0_30px_70px_rgba(0,0,0,0.55)] ${flip.dir > 0 ? "flip-next" : "flip-prev"}`}
                    style={{
                      width: pageWidth,
                      height: pageWidth / aspect,
                      left: flip.dir > 0 && spread && visiblePages.length === 2 ? pageWidth : 0,
                      transformOrigin: flip.dir > 0 ? "left center" : "right center",
                      animationDuration: `${flip.duration}ms`,
                    }}>
                    <div className="flip-face">
                      <PageCanvas doc={doc} page={flip.front} width={pageWidth} />
                      <div className="flip-shade flip-shade-front" style={{ animationDuration: `${flip.duration}ms` }} />
                    </div>
                    <div className="flip-face flip-face-back">
                      {flip.back ? (
                        <PageCanvas doc={doc} page={flip.back} width={pageWidth} />
                      ) : (
                        <div className="h-full w-full bg-[#f7f0dd]" />
                      )}
                      <div className="flip-shade flip-shade-back" style={{ animationDuration: `${flip.duration}ms` }} />
                    </div>
                  </div>
                </>
              ) : null}
              {/* clicar nas bordas vira a página */}
              <button type="button" aria-label="Página anterior" onClick={() => turn(-1)}
                className="absolute inset-y-0 left-0 z-30 w-[11%] cursor-w-resize opacity-0" />
              <button type="button" aria-label="Próxima página" onClick={() => turn(1)}
                className="absolute inset-y-0 right-0 z-30 w-[11%] cursor-e-resize opacity-0" />
              {/* pré-renderização oculta da próxima dupla */}
              <div className="hidden" aria-hidden>
                {prefetchPages.map((p) => (
                  <PageCanvas key={`pre-${p}`} doc={doc} page={p} width={pageWidth} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* barra inferior */}
      <footer className="border-t border-[var(--border)] px-2 py-2 sm:px-4">
        <div className="mb-2 h-1 w-full cursor-pointer rounded bg-white/10"
          role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}
          onClick={(e) => {
            const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            goTo(Math.round(((e.clientX - rect.left) / rect.width) * total));
          }}>
          <div className="h-full rounded bg-[var(--gold)] transition-all" style={{ width: `${progress}%` }} />
        </div>
        <div className="flex items-center justify-center gap-2 text-sm">
          <button type="button" className={iconBtn} onClick={() => turn(-1)} aria-label="Página anterior">
            <ChevronLeft className="size-5" />
          </button>
          <form className="flex items-center gap-1"
            onSubmit={(e) => { e.preventDefault(); goTo(parseInt(pageInput, 10) || 1); }}>
            <input value={pageInput} onChange={(e) => setPageInput(e.target.value)}
              inputMode="numeric" aria-label="Ir para a página"
              className="w-14 rounded border border-[var(--border)] bg-black/30 px-1 py-1 text-center outline-none focus:border-[var(--gold)]" />
            <span className="opacity-60">/ {total || "…"} · {progress}%</span>
          </form>
          <button type="button" className={iconBtn} onClick={() => turn(1)} aria-label="Próxima página">
            <ChevronRight className="size-5" />
          </button>
          <button type="button" className={`${iconBtn} sm:hidden`} aria-label="Aumentar zoom"
            onClick={() => setZoom((z) => (z >= 2 ? 1 : z + 0.5))}>
            <ZoomIn className="size-5" />
          </button>
        </div>
      </footer>
    </div>
  );
}
