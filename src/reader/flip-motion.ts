/**
 * Movimento da virada de página do leitor (estilo flipbook de luxo).
 * Funções puras para poder testar duração/fila e frente/verso da folha.
 */

/** Duração cheia de uma virada isolada — lenta e cinematográfica. */
export const FLIP_DURATION_MS = 880;

/**
 * Duração conforme quantas viradas já estão enfileiradas atrás desta:
 * clique isolado vira com calma; rajada de cliques acelera progressivamente
 * para nunca travar nem ficar segundos virando.
 */
export function flipDurationMs(queuedAhead: number, reducedMotion: boolean): number {
  if (reducedMotion) return 1;
  if (queuedAhead <= 0) return FLIP_DURATION_MS;
  if (queuedAhead === 1) return 560;
  if (queuedAhead === 2) return 430;
  return 320;
}

/** Página-alvo de uma virada a partir da página atual. */
export function flipTarget(
  dir: 1 | -1,
  page: number,
  spread: boolean,
): number {
  if (!spread) return page + dir;
  if (dir > 0) return page === 1 ? 2 : page + 2;
  return page <= 2 ? 1 : page - 2;
}

/**
 * Frente e verso da folha que vira.
 * - Avançando na dupla: frente é a página direita atual, verso é a esquerda
 *   da próxima dupla (pousa sobre ela).
 * - Voltando na dupla: frente é a página esquerda atual, verso é a direita
 *   da dupla anterior.
 * - Página única: frente é a atual, verso é a de destino.
 */
export function leafPages(
  dir: 1 | -1,
  page: number,
  target: number,
  spread: boolean,
  total: number,
): { front: number; back: number | null } {
  if (!spread) return { front: page, back: target };
  if (dir > 0) {
    const front = page === 1 ? 1 : Math.min(page + 1, total);
    return { front, back: target <= total ? target : null };
  }
  const back = target === 1 ? 1 : target + 1;
  return { front: page, back: back <= total ? back : null };
}
