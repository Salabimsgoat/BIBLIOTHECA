import {
  forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "../lib/utils";
import type { LibraryBook, SortMode } from "../lib/library";
import { shelfGroup } from "../lib/library";
import {
  BriefingShelfEngine, type BookOpenTransition, type ShelfMode,
} from "../shelf/BriefingShelfEngine";
import { editionForSeed, motifForSeed } from "../shelf/brief-cover-art";
import type { ShelfBriefBook } from "../shelf/types";

/**
 * Wrapper React da engine 3D original (BriefingShelfEngine), adaptado pela
 * Bibliotheca: em vez de "briefings por semana", recebe livros reais do
 * catálogo, agrupados em prateleiras por categoria/autor/ordenação.
 * As animações de selecionar, retirar, abrir e devolver são as originais.
 */

const CLASSIC_PALETTES = [
  { accent: "#C5A572", ink: "#E9DCC3" },
  { accent: "#d4af6a", ink: "#f0e2c4" },
  { accent: "#b08d57", ink: "#e8d9b8" },
  { accent: "#c9a0e8", ink: "#eadff7" },
];

function toShelfBook(book: LibraryBook, index: number, sort: SortMode): ShelfBriefBook {
  const palette = CLASSIC_PALETTES[index % CLASSIC_PALETTES.length]!;
  const { groupKey, groupLabel } = shelfGroup(book, sort, index);
  return {
    id: book.id,
    date: book.addedAt.slice(0, 10),
    title: book.title,
    shortTitle: book.title,
    tagline: book.description,
    author: book.author,
    category: book.category,
    groupKey,
    groupLabel,
    year: book.year,
    motif: motifForSeed(book.id, []),
    edition: editionForSeed(book.id),
    coverPlaneWidth: 1.62 + ((index % 5) - 2) * 0.02,
    coverImage: book.coverImage ?? null,
    thickness: Math.min(0.34, 0.13 + (book.pages ?? 220) / 2600),
    height: 1.78 + (index % 3) * 0.03,
    cover: book.coverColor,
    accent: palette.accent,
    ink: palette.ink,
    titleColor: palette.ink,
  };
}

export type BriefingBookshelfHandle = {
  browseBy: (direction: number) => void;
  browseTo: (index: number) => void;
  focusBook: (index?: number) => void;
  returnToShelf: () => void;
  resetFocusView: () => void;
};

export type BriefingBookshelfProps = {
  books: LibraryBook[];
  sort: SortMode;
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onModeChange?: (mode: ShelfMode, selectedIndex: number | null) => void;
  onTransition?: (transition: BookOpenTransition) => void;
  scene?: { background?: string; shelf?: string; accent?: string };
  reducedPerformance?: boolean;
  className?: string;
};

export const BriefingBookshelf = forwardRef<BriefingBookshelfHandle, BriefingBookshelfProps>(
  function BriefingBookshelf(
    { books, sort, activeIndex, onActiveIndexChange, onModeChange, onTransition,
      scene, reducedPerformance = false, className },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const engineRef = useRef<BriefingShelfEngine | null>(null);
    const onTransitionRef = useRef(onTransition);
    const callbacksRef = useRef({ onActiveIndexChange, onModeChange });
    const [ready, setReady] = useState(false);
    const [mode, setMode] = useState<ShelfMode>("browse");

    useEffect(() => {
      onTransitionRef.current = onTransition;
      callbacksRef.current = { onActiveIndexChange, onModeChange };
    }, [onTransition, onActiveIndexChange, onModeChange]);

    const structureKey = useMemo(
      () => books.map((b) => `${b.id}:${b.category}:${b.coverImage ? 1 : 0}`).join(",") + `|${sort}`,
      [books, sort],
    );
    const safeIndex = Math.min(Math.max(activeIndex, 0), Math.max(books.length - 1, 0));
    const shelfBooks = useMemo(
      () => books.map((book, index) => toShelfBook(book, index, sort)),
      [books, sort],
    );
    const shelfBooksRef = useRef(shelfBooks);
    useEffect(() => { shelfBooksRef.current = shelfBooks; }, [shelfBooks]);

    const isReading = mode === "open" || mode === "focusing" || mode === "returning";

    useImperativeHandle(ref, () => ({
      browseBy: (direction) => engineRef.current?.browseBy(direction),
      browseTo: (index) => engineRef.current?.browseTo(index),
      focusBook: (index) => engineRef.current?.focusBook(index),
      returnToShelf: () => engineRef.current?.returnToShelf(),
      resetFocusView: () => engineRef.current?.resetFocusView(),
    }));

    const bootIndexRef = useRef(safeIndex);
    bootIndexRef.current = safeIndex;
    const sceneKey = `${scene?.background}|${scene?.shelf}|${scene?.accent}|${reducedPerformance}`;

    useEffect(() => {
      let cancelled = false;
      let engine: BriefingShelfEngine | null = null;
      if (canvasRef.current && shelfBooksRef.current.length > 0) {
        engine = new BriefingShelfEngine(
          canvasRef.current,
          shelfBooksRef.current,
          {
            onActiveIndex: (i) => callbacksRef.current.onActiveIndexChange(i),
            onMode: (nextMode, selectedIndex) => {
              setMode(nextMode);
              callbacksRef.current.onModeChange?.(nextMode, selectedIndex);
            },
            onTransition: (t) => onTransitionRef.current?.(t),
            onReady: () => { if (!cancelled) setReady(true); },
          },
          { initialIndex: bootIndexRef.current, scene, reducedPerformance },
        );
        engineRef.current = engine;
      }
      return () => {
        cancelled = true;
        engine?.dispose();
        engineRef.current = null;
        setReady(false);
      };
      // structureKey/sceneKey dirigem a remontagem quando catálogo ou tema mudam
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [structureKey, sceneKey]);

    useEffect(() => {
      engineRef.current?.updateBooks(shelfBooks);
    }, [shelfBooks]);

    if (books.length === 0) return null;

    return (
      <div
        className={cn("relative isolate h-full min-h-0 w-full overflow-hidden",
          ready && "is-ready", isReading && "is-focused", className)}
        style={{ background: scene?.background }}
      >
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label="Estante 3D da Bibliotheca. Use as setas para navegar e Enter para abrir o livro."
          className={cn(
            "absolute inset-0 block h-full w-full touch-none outline-none transition-opacity duration-200",
            ready ? "opacity-100" : "opacity-0",
            isReading && "pointer-events-none",
            !isReading && ready ? "cursor-grab" : "",
          )}
        />
        {!ready ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-sm tracking-widest text-[var(--gold)]">
            Acendendo as velas da biblioteca…
          </div>
        ) : null}
        <button type="button" aria-label="Livro anterior"
          disabled={safeIndex <= 0 || isReading}
          onClick={() => engineRef.current?.browseBy(-1)}
          className={cn("absolute top-1/2 left-2 z-[17] flex size-10 -translate-y-1/2 cursor-pointer items-center justify-center text-[var(--gold)] opacity-70 transition hover:opacity-100 disabled:opacity-0 md:left-5",
            isReading && "pointer-events-none opacity-0")}>
          <ChevronLeft className="size-6" strokeWidth={1.6} />
        </button>
        <button type="button" aria-label="Próximo livro"
          disabled={safeIndex >= books.length - 1 || isReading}
          onClick={() => engineRef.current?.browseBy(1)}
          className={cn("absolute top-1/2 right-2 z-[17] flex size-10 -translate-y-1/2 cursor-pointer items-center justify-center text-[var(--gold)] opacity-70 transition hover:opacity-100 disabled:opacity-0 md:right-5",
            isReading && "pointer-events-none opacity-0")}>
          <ChevronRight className="size-6" strokeWidth={1.6} />
        </button>
      </div>
    );
  },
);
