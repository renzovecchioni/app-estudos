import { File, Paths } from "expo-file-system";
import { Platform } from "react-native";

/** Nome fixo do áudio da aula no cache (sem extensão): só existe um por vez no aparelho. */
export const LESSON_FILE_NAME = "aula";
/** Pasta que o `expo-audio` cria dentro do cache: `Audio` no Android, `ExpoAudio` no iOS. */
const FOLDERS = ["Audio", "ExpoAudio"];

/** Apaga o arquivo e diz se ele não está mais no aparelho. O que já não existe conta como apagado. */
function erase(open: () => File): boolean {
  try {
    const file = open();
    if (file.exists) file.delete();
    return true;
  } catch {
    return false;
  }
}

/** Tira o áudio do aparelho (na web, da memória da página). `false` = ele continua lá. */
export function discardAudio(uri: string): boolean {
  if (Platform.OS === "web") {
    URL.revokeObjectURL(uri);
    return true;
  }
  return erase(() => new File(uri));
}

/** Apaga o que sobrou de uma gravação anterior (app fechado no meio, exclusão recusada). */
export function discardOldLessonAudio(): void {
  if (Platform.OS === "web") return;
  for (const folder of FOLDERS) erase(() => new File(Paths.cache, folder, `${LESSON_FILE_NAME}.m4a`));
}
