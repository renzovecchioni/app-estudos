import { Share } from "react-native";

import type { PostOut } from "@/api/types";

const MAX_EXCERPT = 200;

/** Só o que qualquer pessoa já pode ver: audiência pública e post que não está em análise. */
export const canShare = (post: PostOut): boolean => post.audience === "public" && post.status === "visible";

function excerpt(text: string): string {
  const chars = Array.from(text.trim()); // por caractere, não por unidade UTF-16 (emoji não parte)
  return chars.length > MAX_EXCERPT ? `${chars.slice(0, MAX_EXCERPT).join("").trimEnd()}…` : chars.join("");
}

/**
 * Abre o compartilhamento do sistema com um trecho do texto e o @autor. Não há link: o app não
 * tem endereço público para publicações.
 */
export async function sharePost(post: PostOut): Promise<void> {
  if (!canShare(post)) return;
  const { username, display_name } = post.author;
  const handle = username ? `@${username}` : (display_name ?? "um colega");
  const text = post.body?.trim() || post.title?.trim() || post.question?.statement.trim() || "";
  const message = text ? `${excerpt(text)}\n— ${handle}` : `Publicação de ${handle}`;
  await Share.share({ message, title: post.title ?? undefined });
}
