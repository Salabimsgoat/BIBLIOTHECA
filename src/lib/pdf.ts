/** Utilidades PDF.js: abertura sob demanda, capa e metadados.
 *  Nenhuma página além das visíveis (e da capa) é renderizada. */
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDocument = pdfjs.PDFDocumentProxy;

export async function openPdf(data: ArrayBuffer): Promise<PdfDocument> {
  return pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
}

export interface ExtractedMeta {
  title?: string;
  author?: string;
  pages: number;
  coverDataUrl: string | null;
}

/** Extrai título/autor dos metadados e renderiza a 1ª página como capa. */
export async function extractPdfMeta(file: Blob): Promise<ExtractedMeta> {
  const data = await file.arrayBuffer();
  const doc = await openPdf(data);
  try {
    let title: string | undefined;
    let author: string | undefined;
    try {
      const meta = await doc.getMetadata();
      const info = meta.info as Record<string, unknown>;
      if (typeof info.Title === "string" && info.Title.trim()) title = info.Title.trim();
      if (typeof info.Author === "string" && info.Author.trim()) author = info.Author.trim();
    } catch { /* metadados opcionais */ }

    let coverDataUrl: string | null = null;
    try {
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      // Capa em boa resolução (estante 3D + detalhe), sem exagero de peso.
      const scale = 720 / base.width;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const webp = canvas.toDataURL("image/webp", 0.85);
        coverDataUrl = webp.startsWith("data:image/webp")
          ? webp
          : canvas.toDataURL("image/jpeg", 0.85);
      }
      page.cleanup();
    } catch { /* capa procedural assume */ }

    return { title, author, pages: doc.numPages, coverDataUrl };
  } finally {
    await doc.loadingTask.destroy();
  }
}
