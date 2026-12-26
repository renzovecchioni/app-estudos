import { ApiError } from "@/api/client";
import { socialErrorMessage } from "@/api/social";
import type { AchievementType, PostIn, PostKind, PostVisibility } from "@/api/types";
import { uploadErrorMessage, type PickedFile } from "@/lib/upload";

// Os mesmos limites da API (`modules/social/schemas.py` e `achievements.py`).
export const MAX_TITLE = 120;
export const MAX_BODY = 5000;
export const MAX_ATTACHMENTS = 4;
export const MIN_CHOICES = 2;
export const MAX_CHOICES = 6;
export const MAX_STATEMENT = 1000;
export const MAX_CHOICE = 200;
export const MAX_EXPLANATION = 1000;
export const MIN_STREAK_DAYS = 3;
export const MIN_WEEK_MINUTES = 60;

export const KINDS: { value: PostKind; label: string }[] = [
  { value: "text", label: "Texto" },
  { value: "doubt", label: "Dúvida" },
  { value: "question", label: "Questão" },
  { value: "summary", label: "Resumo" },
  { value: "material", label: "Material" },
  { value: "achievement", label: "Conquista" },
  { value: "routine", label: "Rotina" },
];

export const ACHIEVEMENT_TYPES: { value: AchievementType; label: string }[] = [
  { value: "streak", label: "Sequência" },
  { value: "week_study", label: "Estudo da semana" },
];

export type AttachmentItem = {
  key: string;
  picked: PickedFile;
  name: string;
  /** O tipo escolhido no seletor; depois do envio vale o que o servidor leu nos bytes. */
  mime: string;
  status: "uploading" | "done" | "failed";
  fileId?: string;
  error?: string;
};

export type QuestionDraft = {
  withChoices: boolean;
  statement: string;
  choices: string[];
  correct: number | null;
  explanation: string;
};

export type Draft = {
  kind: PostKind;
  title: string;
  body: string;
  visibility: PostVisibility;
  subjectId: string | null;
  topicId: string | null;
  question: QuestionDraft;
  achievementType: AchievementType;
  /** Comunidade pública do selo (opcional); a audiência do post não muda. */
  communityId: string | null;
};

export const emptyQuestion = (): QuestionDraft => ({
  withChoices: true,
  statement: "",
  choices: ["", ""],
  correct: null,
  explanation: "",
});

/** Caracteres como a API conta (pontos de código): um emoji vale 1, não 2. */
export const length = (text: string): number => Array.from(text).length;

/** A comparação da API entre alternativas: sem diferenciar caixa nem espaços repetidos. */
export const choiceKey = (text: string): string =>
  text.trim().split(/\s+/).join(" ").toLowerCase().replace(/ß/g, "ss");

export const letter = (index: number): string => String.fromCharCode(65 + index);

/** Texto do post na API: sem espaços nas pontas e vazio vira ausente. */
const clean = (text: string): string | undefined => {
  const trimmed = text.trim();
  return trimmed ? trimmed : undefined;
};

export type DraftContext = {
  attachments: AttachmentItem[];
  /** Por que a conquista não pode ser publicada agora (ou `null`), vindo dos dados reais. */
  achievementIssue: string | null;
};

const hasImage = (items: AttachmentItem[]) =>
  items.some((a) => a.status === "done" && a.mime.startsWith("image/"));

/**
 * O que impede de publicar, na ordem em que vale a pena mostrar. Espelha as regras da API
 * (`PostIn` e `create_post`); a lista vazia = pode publicar.
 */
export function draftIssues(draft: Draft, ctx: DraftContext): string[] {
  const issues: string[] = [];
  const { attachments } = ctx;
  if (attachments.some((a) => a.status === "uploading")) issues.push("Aguarde o envio dos anexos.");
  if (attachments.some((a) => a.status === "failed")) {
    issues.push("Há um anexo que falhou: tente de novo ou remova.");
  }
  if (length(draft.title) > MAX_TITLE) issues.push(`O título passa de ${MAX_TITLE} caracteres.`);

  const sent = attachments.filter((a) => a.status === "done");
  const hasText = !!clean(draft.title) || !!clean(draft.body);
  const { kind } = draft;
  if (kind !== "question" && kind !== "achievement" && length(draft.body) > MAX_BODY) {
    issues.push(`O texto passa de ${MAX_BODY} caracteres.`);
  }

  if (kind === "text" && !clean(draft.body) && sent.length === 0) {
    issues.push("Escreva um texto ou anexe um arquivo.");
  } else if ((kind === "doubt" || kind === "summary" || kind === "material") && !hasText && sent.length === 0) {
    issues.push("Escreva um título, um texto ou anexe um arquivo.");
  } else if (kind === "routine" && !hasImage(attachments)) {
    issues.push("Adicione ao menos uma imagem da rotina.");
  } else if (kind === "achievement" && ctx.achievementIssue) {
    issues.push(ctx.achievementIssue);
  } else if (kind === "question") {
    issues.push(...questionIssues(draft.question));
  }
  return issues;
}

function questionIssues(q: QuestionDraft): string[] {
  const issues: string[] = [];
  if (!q.statement.trim()) issues.push("Escreva o enunciado da questão.");
  else if (length(q.statement) > MAX_STATEMENT) {
    issues.push(`O enunciado passa de ${MAX_STATEMENT} caracteres.`);
  }
  if (length(q.explanation) > MAX_EXPLANATION) {
    issues.push(`A explicação passa de ${MAX_EXPLANATION} caracteres.`);
  }
  if (!q.withChoices) return issues;
  if (q.choices.length < MIN_CHOICES || q.choices.length > MAX_CHOICES) {
    issues.push(`Use de ${MIN_CHOICES} a ${MAX_CHOICES} alternativas.`);
  } else if (q.choices.some((c) => !c.trim())) {
    issues.push("Preencha todas as alternativas.");
  } else if (q.choices.some((c) => length(c) > MAX_CHOICE)) {
    issues.push(`Cada alternativa pode ter até ${MAX_CHOICE} caracteres.`);
  } else if (new Set(q.choices.map(choiceKey)).size !== q.choices.length) {
    issues.push("As alternativas precisam ser diferentes entre si.");
  } else if (q.correct === null || q.correct >= q.choices.length) {
    issues.push("Marque a alternativa correta.");
  }
  return issues;
}

/** Tipos com texto livre: só neles a publicação pode ter vindo de uma resposta da IA (`ai_message_id`). */
export const AI_SHARE_KINDS: PostKind[] = ["text", "doubt", "summary", "material"];

/**
 * O corpo de `POST /posts`. Só chama com `draftIssues` vazio. Anexos: só os já enviados. `aiMessageId` é a
 * resposta do Tutor que originou o texto: o servidor confere que é do autor e marca `ai_generated`.
 */
export function buildPost(draft: Draft, attachments: AttachmentItem[], aiMessageId?: string | null): PostIn {
  const { kind } = draft;
  const post: PostIn = { kind, visibility: draft.visibility };
  // Questão leva o enunciado no lugar do texto; conquista tem o texto montado pelo servidor.
  const title = kind === "question" ? undefined : clean(draft.title);
  const body = kind === "question" || kind === "achievement" ? undefined : clean(draft.body);
  if (title) post.title = title;
  if (body) post.body = body;
  if (draft.communityId) post.community_id = draft.communityId;
  if (draft.subjectId) {
    post.subject_id = draft.subjectId;
    if (draft.topicId) post.topic_id = draft.topicId;
  }
  const ids = attachments.flatMap((a) => (a.status === "done" && a.fileId ? [a.fileId] : []));
  if (ids.length) post.attachment_file_ids = ids;
  if (kind === "question") {
    const q = draft.question;
    post.question = { statement: q.statement.trim() };
    if (q.withChoices && q.correct !== null) {
      post.question.choices = q.choices.map((c) => c.trim());
      post.question.correct_index = q.correct;
    }
    const explanation = clean(q.explanation);
    if (explanation) post.question.explanation = explanation;
  }
  if (kind === "achievement") post.achievement_type = draft.achievementType;
  if (aiMessageId && AI_SHARE_KINDS.includes(kind)) post.ai_message_id = aiMessageId;
  return post;
}

/**
 * Mensagem para quem tentou publicar. 403 e 429 mostram o texto do servidor (sem acento, como
 * decidido); 422/404/409 são traduzidos aqui, porque o texto cru do servidor não é para a tela.
 */
export function publishErrorMessage(
  error: unknown,
  draft: Pick<Draft, "achievementType"> & { communityId?: string | null },
): string {
  if (error instanceof ApiError && !error.network) {
    const text = error.message;
    if (error.status === 404 && draft.communityId) {
      // Não dá para saber qual dos itens sumiu; a comunidade é o mais provável (saí dela, foi apagada).
      return "A comunidade não está mais disponível, ou um anexo, a matéria ou o assunto. Escolha “Nenhuma” em “Publicar em uma comunidade” ou confira os itens e tente de novo.";
    }
    if (error.status === 404) {
      return "Um anexo, a matéria ou o assunto não está mais disponível. Confira e tente de novo.";
    }
    if (error.status === 409) {
      return "Um dos anexos já está em uso em outra publicação. Remova-o e anexe de novo.";
    }
    if (error.status === 422) {
      if (/imagem invalida/i.test(text)) return socialErrorMessage(error);
      if (/rotina precisa/i.test(text)) return "A rotina precisa de ao menos uma imagem.";
      if (/nao ha o que compartilhar/i.test(text)) {
        const what = draft.achievementType === "streak" ? "sua sequência" : "seu estudo da semana";
        return `Ainda não há o que compartilhar. Confira ${what} e tente de novo.`;
      }
      if (/so para seguidores/i.test(text)) {
        return "Seu perfil é só para seguidores: a publicação também precisa ser só para seguidores.";
      }
      if (/assunto nao pertence/i.test(text)) return "O assunto não pertence à matéria escolhida.";
      return "Confira os dados e tente de novo.";
    }
  }
  return socialErrorMessage(error);
}

/** Mensagem de um anexo que não subiu (`POST /files`). `origin`: onde ele ia ser usado. */
export function attachmentErrorMessage(error: unknown, origin: "publicação" | "mensagem" = "publicação"): string {
  if (!(error instanceof ApiError)) return uploadErrorMessage(0);
  if (error.network) return "Sem conexão com a internet. Verifique e tente de novo.";
  if (error.status === 422) return "Imagem inválida. Use PNG, JPEG ou WebP.";
  if (error.status === 429 && /ainda nao usados/i.test(error.message)) {
    // Esperar não resolve: o teto só libera quando arquivos sem uso são removidos.
    return `Você tem arquivos enviados que ainda não foram usados em nenhuma ${origin}. Esperar não resolve: remova anexos desta ${origin} para liberar espaço.`;
  }
  if (error.status === 429) {
    return "Muitos envios em pouco tempo ou arquivos enviados e ainda sem uso. Aguarde e tente de novo.";
  }
  return uploadErrorMessage(error.status);
}
