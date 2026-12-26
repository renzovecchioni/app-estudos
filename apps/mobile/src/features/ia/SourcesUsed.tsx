import { Text } from "@/ui/Text";

/** "Usei: matéria, 3 erros recentes". Só aparece quando a resposta devolve fontes. Vive na bolha da IA (superfície do tema), por isso o tom comum. */
export function SourcesUsed({ sources }: { sources: string[] }) {
  if (sources.length === 0) return null;
  return <Text variant="caption">{`Usei: ${sources.join(", ")}`}</Text>;
}
