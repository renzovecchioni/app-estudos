import type { TutorMessageFile } from "@/api/types";
import { plural } from "@/lib/format";
import type { PickedFile } from "@/lib/upload";

import type { AttachmentItem } from "@/features/rede/composer";

// Os mesmos limites do servidor (`ai/attachments.py`): 3 imagens e 1 PDF por mensagem, imagem de até
// 5 MiB (acima disso a análise é recusada), PDF dentro do teto de upload de 10 MiB.
export const MAX_TUTOR_IMAGES = 3;
export const MAX_TUTOR_PDFS = 1;
export const MAX_TUTOR_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_TUTOR_PDF_BYTES = 10 * 1024 * 1024;

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

type Described = { mimeType?: string; mime?: string; name: string };
export type AttachmentKind = "image" | "pdf" | "other";

/** Tipo pelo que o seletor ou o servidor disse; sem tipo, pela extensão do nome. */
export function attachmentKind(f: Described): AttachmentKind {
  const mime = (f.mime ?? f.mimeType ?? "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (!mime) {
    if (/\.pdf$/i.test(f.name)) return "pdf";
    if (/\.(png|jpe?g|webp)$/i.test(f.name)) return "image";
  }
  return "other";
}

export function attachmentCounts(items: AttachmentItem[]): { images: number; pdfs: number } {
  const kinds = items.map((i) => attachmentKind(i));
  return { images: kinds.filter((k) => k === "image").length, pdfs: kinds.filter((k) => k === "pdf").length };
}

/** Por que este arquivo não pode entrar na mensagem (ou `null`). Roda antes do upload. */
export function tutorAttachmentIssue(picked: PickedFile, current: AttachmentItem[]): string | null {
  const kind = attachmentKind(picked);
  const { images, pdfs } = attachmentCounts(current);
  if (kind === "other") return "Esse tipo de arquivo não é aceito. Use PNG, JPEG, WebP ou PDF.";
  if (kind === "image") {
    if (picked.mimeType && !IMAGE_MIMES.has(picked.mimeType.toLowerCase())) {
      return "Esse formato de imagem não é aceito. Use PNG, JPEG ou WebP.";
    }
    if (images >= MAX_TUTOR_IMAGES) return `No máximo ${MAX_TUTOR_IMAGES} imagens por mensagem.`;
    if (picked.size !== undefined && picked.size > MAX_TUTOR_IMAGE_BYTES) {
      return "A imagem tem mais de 5 MB e não pode ser analisada. Escolha uma menor ou tire a foto de novo.";
    }
    return null;
  }
  if (pdfs >= MAX_TUTOR_PDFS) return `No máximo ${MAX_TUTOR_PDFS} PDF por mensagem.`;
  if (picked.size !== undefined && picked.size > MAX_TUTOR_PDF_BYTES) return "O PDF tem mais de 10 MB.";
  return null;
}

/** Por que não dá para enviar enquanto houver anexo subindo ou que falhou. */
export function attachmentsBlock(items: AttachmentItem[]): string | null {
  if (items.some((a) => a.status === "uploading")) return "Aguarde o envio dos anexos.";
  if (items.some((a) => a.status === "failed")) return "Há um anexo que falhou: tente de novo ou remova.";
  return null;
}

/** "2 imagens anexadas", "1 PDF anexado", "1 imagem e 1 PDF anexados" (ou `null` sem anexos). */
export function attachmentSummary(files: { mime: string }[] | TutorMessageFile[]): string | null {
  const images = files.filter((f) => f.mime.startsWith("image/")).length;
  const pdfs = files.filter((f) => f.mime === "application/pdf").length;
  const parts = [
    ...(images ? [plural(images, "imagem", "imagens")] : []),
    ...(pdfs ? [plural(pdfs, "PDF", "PDFs")] : []),
  ];
  if (!parts.length) return null;
  const noun = parts.join(" e ");
  // Concordância: "1 imagem anexada", "2 imagens anexadas", "1 PDF anexado", "1 imagem e 1 PDF anexados".
  if (images && !pdfs) return `${noun} ${images === 1 ? "anexada" : "anexadas"}`;
  return `${noun} ${images + pdfs > 1 ? "anexados" : "anexado"}`;
}
