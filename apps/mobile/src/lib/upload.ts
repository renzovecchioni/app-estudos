import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";

export type PickedFile = { uri: string; name: string; mimeType?: string; file?: File };

/** Corpo multipart com o campo `file`. Na web o seletor já devolve um `File`; no nativo, `{ uri }`. */
export function toFormData(f: PickedFile): FormData {
  const form = new FormData();
  if (Platform.OS === "web") {
    if (!f.file) throw new Error("O navegador não devolveu o arquivo escolhido.");
    form.append("file", f.file);
  } else {
    form.append("file", {
      uri: f.uri,
      name: f.name,
      type: f.mimeType ?? "application/octet-stream",
    } as unknown as Blob);
  }
  return form;
}

export async function pickPdf(): Promise<PickedFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: "application/pdf",
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.[0]) return null;
  const a = result.assets[0];
  return { uri: a.uri, name: a.name, mimeType: a.mimeType, file: a.file };
}

export async function pickImage(): Promise<PickedFile | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    quality: 0.9,
  });
  if (result.canceled || !result.assets?.[0]) return null;
  const a = result.assets[0];
  const ext = a.mimeType?.split("/")[1]?.replace("jpeg", "jpg") ?? "jpg";
  return { uri: a.uri, name: a.fileName ?? `imagem.${ext}`, mimeType: a.mimeType, file: a.file };
}

export function uploadErrorMessage(status: number): string {
  if (status === 413) return "Arquivo maior que 10 MB.";
  if (status === 415) return "Use PDF, PNG, JPEG ou WebP.";
  return "Não foi possível enviar. Tente de novo.";
}
