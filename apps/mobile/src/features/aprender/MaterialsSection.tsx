import { useState } from "react";
import { Linking, StyleSheet, View } from "react-native";

import {
  useCreateFlashcard,
  useCreateMaterial,
  useDeleteFlashcard,
  useDeleteMaterial,
  useFlashcards,
  useMaterials,
  useOpenFile,
  useUploadFile,
} from "@/api/materials";
import { ApiError } from "@/api/client";
import type { Flashcard, Material, MaterialKind } from "@/api/types";
import { StructuredMaterial } from "@/features/aprender/StructuredMaterial";
import { AiBadge } from "@/features/ia/AiBadge";
import { pickImage, pickPdf, toFormData, uploadErrorMessage, type PickedFile } from "@/lib/upload";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Chip } from "@/ui/Chip";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

type Filter = "all" | "note" | "link" | "files" | "cards";
type Form = "note" | "link" | "card" | null;

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "Tudo" },
  { value: "note", label: "Notas" },
  { value: "link", label: "Links" },
  { value: "files", label: "Arquivos" },
  { value: "cards", label: "Flashcards" },
];

const KIND_LABEL: Record<string, string> = {
  note: "Nota",
  link: "Link",
  pdf: "PDF",
  image: "Imagem",
  mindmap: "Mapa mental",
  exercises: "Exercícios",
};

/** Rótulo do tipo; um tipo que o app ainda não conhece (servidor mais novo) vira "Material", sem quebrar. */
const kindLabel = (m: Material) => (Object.hasOwn(KIND_LABEL, m.kind) ? KIND_LABEL[m.kind] : "Material");

/** Mapa mental e exercícios guardam JSON em `body`: nunca vai para a tela como texto. */
const isStructured = (m: Material) => m.kind === "mindmap" || m.kind === "exercises";

/** De onde veio o material copiado; `null` no próprio (e em resposta antiga, sem o campo). */
const sourceNoun = (m: Material) =>
  m.origin === "post" ? "publicação" : m.origin === "message" ? "mensagem" : null;

/** Texto da origem. `source_label` é texto puro ("@autor" ou "@autor · #canal"). */
const originLabel = (m: Material) =>
  sourceNoun(m) ? `Salvo de ${m.source_label ?? `uma ${sourceNoun(m)}`}` : null;

/** Gravação de aula: de onde veio (o título da aula vem em `source_label`, texto puro). */
const recordingLabel = (m: Material) => (m.origin === "recording" ? (m.source_label ?? "Gravação de aula") : null);

const URL_RE = /^https?:\/\/\S+$/i;
const snippet = (text: string | null) => (text && text.length > 120 ? `${text.slice(0, 120)}…` : text);

/** Remover pede um segundo toque ("Confirmar remoção") para não apagar sem querer. */
function RemoveButton({ title, onConfirm, busy }: { title: string; onConfirm: () => void; busy: boolean }) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <Button
      label="Confirmar remoção"
      accessibilityLabel={`Confirmar remoção de ${title}`}
      disabled={busy}
      onPress={onConfirm}
    />
  ) : (
    <Button
      label="Remover"
      variant="ghost"
      accessibilityLabel={`Remover ${title}`}
      onPress={() => setArmed(true)}
    />
  );
}

export function MaterialsSection({ subjectId }: { subjectId: string }) {
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim(), 300);
  const [filter, setFilter] = useState<Filter>("all");
  const [form, setForm] = useState<Form>(null);
  const [error, setError] = useState<string | null>(null);

  // "Arquivos" não tem `kind` único na API (pdf e image): busca tudo e filtra aqui.
  const kind: MaterialKind | undefined = filter === "note" || filter === "link" ? filter : undefined;
  const wantsMaterials = filter !== "cards";
  const wantsCards = filter === "all" || filter === "cards";
  const materials = useMaterials(subjectId, { q, kind, enabled: wantsMaterials });
  const cards = useFlashcards(subjectId, q, wantsCards);

  const createMaterial = useCreateMaterial();
  const createCard = useCreateFlashcard();
  const deleteMaterial = useDeleteMaterial();
  const deleteCard = useDeleteFlashcard();
  const uploadFile = useUploadFile();
  const openFile = useOpenFile();
  const [fileError, setFileError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [front, setFront] = useState("");
  const [back, setBack] = useState("");

  function open(next: Form) {
    setError(null);
    setForm((current) => (current === next ? null : next));
  }

  function close() {
    setForm(null);
    setError(null);
    setTitle("");
    setText("");
    setUrl("");
    setFront("");
    setBack("");
  }

  async function run(action: Promise<unknown>) {
    try {
      await action;
      close();
    } catch {
      setError("Não foi possível salvar. Tente de novo.");
    }
  }

  const baseName = (name: string) => name.replace(/\.[^./\\]+$/, "") || name;

  /** Escolhe, envia o arquivo e só então cria o material (tipo vindo do servidor, pela assinatura). */
  async function addFile(pick: () => Promise<PickedFile | null>) {
    setFileError(null);
    let picked: PickedFile | null;
    try {
      picked = await pick();
    } catch {
      return setFileError("Não foi possível abrir o seletor de arquivos.");
    }
    if (!picked) return; // cancelou
    try {
      const sent = await uploadFile.mutateAsync(toFormData(picked));
      await createMaterial.mutateAsync({
        subject_id: subjectId,
        kind: sent.mime === "application/pdf" ? "pdf" : "image",
        title: baseName(picked.name),
        file_id: sent.id,
      });
    } catch (e) {
      setFileError(uploadErrorMessage(e instanceof ApiError ? e.status : 0));
    }
  }

  async function openMaterialFile(id: string) {
    setFileError(null);
    try {
      await openFile.mutateAsync(id);
    } catch {
      setFileError("Não foi possível abrir o arquivo. Tente de novo.");
    }
  }

  function saveNote() {
    if (!title.trim() || !text.trim()) return setError("Preencha o título e o texto.");
    return run(
      createMaterial.mutateAsync({ subject_id: subjectId, kind: "note", title: title.trim(), body: text.trim() }),
    );
  }

  function saveLink() {
    if (!title.trim()) return setError("Preencha o título.");
    if (!URL_RE.test(url.trim())) return setError("Use um endereço que comece com http:// ou https://.");
    return run(
      createMaterial.mutateAsync({ subject_id: subjectId, kind: "link", title: title.trim(), url: url.trim() }),
    );
  }

  function saveCard() {
    if (!front.trim() || !back.trim()) return setError("Preencha a frente e o verso.");
    return run(
      createCard.mutateAsync({ subject_id: subjectId, front: front.trim(), back: back.trim() }),
    );
  }

  // Uma consulta desativada ainda devolve o que tinha em cache: só mostra o que o chip pede.
  const shownMaterials = wantsMaterials
    ? (materials.data ?? []).filter((m) =>
        filter === "files" ? m.kind === "pdf" || m.kind === "image" : true,
      )
    : [];
  const shownCards = wantsCards ? (cards.data ?? []) : [];
  const loaded = (!wantsMaterials || materials.data) && (!wantsCards || cards.data);
  const empty = loaded && shownMaterials.length === 0 && shownCards.length === 0;
  const filtering = q !== "" || filter !== "all";

  return (
    <View style={styles.wrap}>
      <Field label="Buscar na biblioteca" value={search} onChangeText={setSearch} placeholder="Título ou texto" />
      <View style={styles.chips}>
        {FILTERS.map((f) => (
          <Chip key={f.value} label={f.label} active={f.value === filter} onPress={() => setFilter(f.value)} />
        ))}
      </View>
      <View style={styles.chips}>
        <Button label="Nova nota" variant="ghost" onPress={() => open("note")} />
        <Button label="Novo link" variant="ghost" onPress={() => open("link")} />
        <Button label="Novo flashcard" variant="ghost" onPress={() => open("card")} />
        <Button
          label="Adicionar PDF"
          variant="ghost"
          disabled={uploadFile.isPending || createMaterial.isPending}
          onPress={() => addFile(pickPdf)}
        />
        <Button
          label="Adicionar imagem"
          variant="ghost"
          disabled={uploadFile.isPending || createMaterial.isPending}
          onPress={() => addFile(pickImage)}
        />
      </View>
      <ErrorText>{fileError}</ErrorText>

      {form === "note" ? (
        <Card style={styles.card}>
          <Field label="Título da nota" value={title} onChangeText={setTitle} maxLength={200} />
          <Field label="Texto da nota" value={text} onChangeText={setText} multiline maxLength={20000} />
          <ErrorText>{error}</ErrorText>
          <Button label="Salvar nota" disabled={createMaterial.isPending} onPress={saveNote} />
        </Card>
      ) : null}
      {form === "link" ? (
        <Card style={styles.card}>
          <Field label="Título do link" value={title} onChangeText={setTitle} maxLength={200} />
          <Field
            label="Endereço do link"
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            keyboardType="url"
            placeholder="https://"
            maxLength={2000}
          />
          <ErrorText>{error}</ErrorText>
          <Button label="Salvar link" disabled={createMaterial.isPending} onPress={saveLink} />
        </Card>
      ) : null}
      {form === "card" ? (
        <Card style={styles.card}>
          <Field label="Frente" value={front} onChangeText={setFront} multiline maxLength={500} />
          <Field label="Verso" value={back} onChangeText={setBack} multiline maxLength={2000} />
          <ErrorText>{error}</ErrorText>
          <Button label="Salvar flashcard" disabled={createCard.isPending} onPress={saveCard} />
        </Card>
      ) : null}

      {materials.isError || cards.isError ? (
        <ErrorState
          onRetry={() => {
            materials.refetch();
            cards.refetch();
          }}
        />
      ) : null}
      {empty ? (
        <Text tone="muted">
          {filtering ? "Nada encontrado para a busca." : "Sua biblioteca desta matéria está vazia."}
        </Text>
      ) : null}

      {shownMaterials.map((m: Material) => (
        <Card key={m.id} style={styles.card}>
          <Text variant="label">{kindLabel(m)}</Text>
          <Text variant="heading">{m.title}</Text>
          {m.ai_generated ? <AiBadge /> : null}
          {originLabel(m) ? <Badge label={originLabel(m)!} tone="info" /> : null}
          {recordingLabel(m) ? <Badge label={recordingLabel(m)!} tone="info" /> : null}
          {isStructured(m) ? (
            <StructuredMaterial material={m} />
          ) : m.kind === "link" ? (
            <Text variant="caption" numberOfLines={1}>
              {m.url}
            </Text>
          ) : m.body && sourceNoun(m) && m.kind !== "note" ? (
            // PDF ou imagem salvos da Rede ou de um canal: `body` é o texto de lá (contexto do arquivo),
            // não o conteúdo do material. Aparece inteiro, limitado a 3 linhas na tela.
            <View>
              <Text variant="label">{`Texto da ${sourceNoun(m)}`}</Text>
              <Text variant="caption" numberOfLines={3}>
                {m.body}
              </Text>
            </View>
          ) : m.body ? (
            <Text variant="caption">{snippet(m.body)}</Text>
          ) : null}
          <View style={styles.chips}>
            {m.kind === "link" && m.url ? (
              <Button
                label="Abrir"
                variant="ghost"
                accessibilityLabel={`Abrir ${m.title}`}
                onPress={() => Linking.openURL(m.url!)}
              />
            ) : null}
            {m.file_id ? (
              <Button
                label="Abrir"
                variant="ghost"
                accessibilityLabel={`Abrir ${m.title}`}
                disabled={openFile.isPending}
                onPress={() => openMaterialFile(m.file_id!)}
              />
            ) : null}
            <RemoveButton
              title={m.title}
              busy={deleteMaterial.isPending}
              onConfirm={() => deleteMaterial.mutate(m.id)}
            />
          </View>
        </Card>
      ))}
      {shownCards.map((c: Flashcard) => (
        <Card key={c.id} style={styles.card}>
          <Text variant="label">Flashcard</Text>
          <Text variant="heading">{c.front}</Text>
          {c.ai_generated ? <AiBadge /> : null}
          <Text variant="caption">{snippet(c.back)}</Text>
          <View style={styles.chips}>
            <RemoveButton
              title={c.front}
              busy={deleteCard.isPending}
              onConfirm={() => deleteCard.mutate(c.id)}
            />
          </View>
        </Card>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.md },
  card: { gap: tokens.space.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
