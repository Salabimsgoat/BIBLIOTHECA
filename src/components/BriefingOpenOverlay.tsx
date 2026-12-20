import { Component, type CSSProperties, type ReactNode } from "react";
import type { BookOpenTransition, ShelfMode } from "../shelf/BriefingShelfEngine";

/**
 * Transição original do repositório: o painel do leitor expande a partir do
 * retângulo da página aberta em 3D até ocupar a tela. A Bibliotheca troca o
 * leitor demonstrativo pelo leitor PDF real (children) e o painel branco
 * pela sala de leitura escura do tema.
 */
const PAGE_CONTENT_INSET = 0.05;

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}
function easeOutCubic(value: number) {
  const t = clamp01(value);
  return 1 - (1 - t) ** 3;
}
function insetRect(rect: NonNullable<BookOpenTransition["readerRect"]>, fraction: number) {
  const padX = rect.width * fraction;
  const padY = rect.height * fraction;
  return {
    x: rect.x + padX,
    y: rect.y + padY,
    width: Math.max(120, rect.width - padX * 2),
    height: Math.max(160, rect.height - padY * 2),
  };
}

export function BriefingOpenOverlay({
  mode,
  transition,
  children,
}: {
  mode: ShelfMode;
  transition: BookOpenTransition | null;
  children: ReactNode;
}) {
  const isActive = mode === "focusing" || mode === "open" || mode === "returning";
  if (!isActive) return null;

  const expand = transition?.expand ?? (mode === "open" ? 1 : 0);
  const rawRect = transition?.readerRect;
  const viewport = transition?.viewport ?? { width: 0, height: 0 };
  const startRect = rawRect ? insetRect(rawRect, PAGE_CONTENT_INSET) : null;
  const eased = easeOutCubic(expand);
  const contentOpacity =
    mode === "open" ? 1 : mode === "returning" ? clamp01(expand) : clamp01((expand - 0.55) / 0.35);
  const showPanel = expand > 0.04 || mode === "open" || mode === "returning";
  if (!showPanel) return null;

  let panelStyle: CSSProperties;
  if (startRect && viewport.width > 0) {
    panelStyle = {
      position: "absolute",
      left: startRect.x + (0 - startRect.x) * eased,
      top: startRect.y + (0 - startRect.y) * eased,
      width: startRect.width + (viewport.width - startRect.width) * eased,
      height: startRect.height + (viewport.height - startRect.height) * eased,
      opacity: eased,
      overflow: "hidden",
      borderRadius: `${Math.max(0, 18 * (1 - eased))}px`,
      boxShadow: expand < 0.98
        ? `0 ${24 * (1 - expand)}px ${64 * (1 - expand)}px rgba(0,0,0,${0.5 * (1 - expand)})`
        : "none",
    };
  } else {
    panelStyle = { position: "absolute", inset: 0, opacity: eased, overflow: "hidden" };
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-40">
      <div
        style={{ ...panelStyle, background: "var(--bg)" }}
        className="pointer-events-auto flex flex-col"
      >
        <div className="flex min-h-0 flex-1 flex-col" style={{ opacity: contentOpacity }}>
          {children}
        </div>
        {/* Nunca painel escuro mudo: enquanto o conteúdo ainda está
            transparente na transição, o aviso fica visível por cima. */}
        {mode === "focusing" && contentOpacity < 1 ? (
          <p role="status"
            className="pointer-events-none absolute inset-0 flex items-center justify-center font-display tracking-widest text-[var(--gold)]">
            Abrindo volume…
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Se o chunk do leitor (lazy) falhar ao baixar, o Suspense sozinho
 * derrubaria a tela inteira. Aqui vira aviso com saída — nunca preto mudo.
 */
export class ReaderErrorBoundary extends Component<
  { onClose: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <p className="font-display text-lg text-[var(--gold)]">O leitor não carregou</p>
        <p className="mt-2 max-w-md text-sm opacity-70">
          Falha ao baixar o leitor de PDF — pode ser a conexão. Recarregue a
          página ou volte à estante e tente abrir de novo.
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button type="button" onClick={() => window.location.reload()}
            className="cursor-pointer rounded border border-[var(--gold)] bg-[var(--gold)]/10 px-4 py-2 text-[var(--gold)]">
            Recarregar a página
          </button>
          <button type="button" onClick={this.props.onClose}
            className="cursor-pointer rounded border border-[var(--border)] px-4 py-2">
            Voltar à estante
          </button>
        </div>
      </div>
    );
  }
}
