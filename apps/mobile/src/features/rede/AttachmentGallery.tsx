import { FileText } from "lucide-react-native";
import { useState } from "react";
import { Image, Platform, Pressable, StyleSheet, View } from "react-native";

import { useOpenFile } from "@/api/materials";
import { useFileUrl } from "@/api/social";
import type { AttachmentOut } from "@/api/types";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Abre o arquivo inteiro pelo link assinado (o mesmo caminho para imagem e PDF). */
function useOpenAttachment(fileId: string) {
  const open = useOpenFile();
  const [error, setError] = useState<string | null>(null);
  async function openFile() {
    setError(null);
    try {
      await open.mutateAsync(fileId);
    } catch {
      setError("Não foi possível abrir o arquivo. Tente de novo.");
    }
  }
  return { openFile, opening: open.isPending, error };
}

/** De onde são os anexos, para o rótulo da imagem. */
type Origin = "publicação" | "mensagem";
type ImageProps = {
  fileId: string;
  index: number;
  total: number;
  authorName: string;
  cropped: boolean;
  origin: Origin;
};

/**
 * Uma imagem anexada: espaço acessível enquanto carrega, texto se não puder ser exibida. O toque abre
 * o arquivo inteiro; na lista (`cropped`) ela preenche o espaço e pode ser cortada, no detalhe não.
 */
function GalleryImage({ fileId, index, total, authorName, cropped, origin }: ImageProps) {
  const { colors } = useTheme();
  const url = useFileUrl(fileId);
  const { openFile, opening, error } = useOpenAttachment(fileId);
  // A falha vale só para a URL que falhou: a renovada (a anterior venceu) tem nova chance.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const box = [styles.image, { backgroundColor: colors.surface }];
  // Só sem imagem para mostrar: um refetch que falha não troca uma imagem boa por "indisponível".
  if ((!url.data && url.isError) || (url.data && failedUrl === url.data)) {
    return (
      <View style={[box, styles.center]}>
        <Text variant="caption">Imagem indisponível</Text>
      </View>
    );
  }
  if (!url.data) {
    return <View accessibilityLabel={`Carregando imagem ${index} de ${total}`} style={box} />;
  }
  return (
    <View>
      <Pressable
        // O react-native-web não traduz "imagebutton": sem isto a imagem ficaria sem papel na web.
        accessibilityRole={Platform.OS === "web" ? "button" : "imagebutton"}
        accessibilityLabel={`Abrir imagem ${index} de ${total} da ${origin} de ${authorName}`}
        accessibilityState={{ disabled: opening }}
        disabled={opening}
        onPress={openFile}
      >
        <Image
          testID={`gallery-image-${fileId}`}
          source={{ uri: url.data }}
          resizeMode={cropped ? "cover" : "contain"}
          onError={() => setFailedUrl(url.data)}
          style={box}
        />
      </Pressable>
      <ErrorText>{error}</ErrorText>
    </View>
  );
}

function PdfRow({ fileId, label }: { fileId: string; label: string }) {
  const { colors } = useTheme();
  const { openFile, opening, error } = useOpenAttachment(fileId);

  return (
    <View>
      <View style={[styles.file, { backgroundColor: colors.surface }]}>
        <FileText size={24} color={colors.ink} />
        <Text variant="label" style={styles.fileName}>
          {label}
        </Text>
        <Button
          label="Abrir"
          variant="ghost"
          accessibilityLabel={`Abrir ${label}`}
          disabled={opening}
          onPress={openFile}
        />
      </View>
      <ErrorText>{error}</ErrorText>
    </View>
  );
}

/** Anexos de uma publicação ou mensagem: imagens na tela e PDFs como linha com "Abrir" (link assinado). */
export function AttachmentGallery({
  attachments,
  authorName,
  cropped = false,
  origin = "publicação",
}: {
  attachments: AttachmentOut[];
  authorName: string;
  /** Lista: a imagem preenche o espaço 4:3 (pode cortar). Sem isto aparece inteira. */
  cropped?: boolean;
  origin?: Origin;
}) {
  if (attachments.length === 0) return null;
  const isImage = (a: AttachmentOut) => a.mime.startsWith("image/");
  const images = attachments.filter(isImage);
  const others = attachments.filter((a) => !isImage(a));
  const nameFor = (a: AttachmentOut, i: number) => {
    const base = a.mime === "application/pdf" ? "PDF" : "Arquivo";
    return others.length > 1 ? `${base} ${i + 1}` : base;
  };
  return (
    <View style={styles.wrap}>
      {images.map((a, i) => (
        <GalleryImage
          key={a.file_id}
          fileId={a.file_id}
          index={i + 1}
          total={images.length}
          authorName={authorName}
          cropped={cropped}
          origin={origin}
        />
      ))}
      {others.map((a, i) => (
        <PdfRow key={a.file_id} fileId={a.file_id} label={nameFor(a, i)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: tokens.space.sm },
  image: { width: "100%", aspectRatio: 4 / 3, borderRadius: tokens.radius.option },
  center: { alignItems: "center", justifyContent: "center" },
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: tokens.space.sm,
    padding: tokens.space.sm,
    borderRadius: tokens.radius.option,
  },
  fileName: { flex: 1 },
});
