import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";

import { useSubjectCards } from "@/api/learn";
import { MaterialsSection } from "@/features/aprender/MaterialsSection";
import { OverviewSection } from "@/features/aprender/OverviewSection";
import { QuestionsSection } from "@/features/aprender/QuestionsSection";
import { createForSubjectHref } from "@/features/ia/routes";
import { Button } from "@/ui/Button";
import { Screen } from "@/ui/Screen";
import { SegmentedControl } from "@/ui/SegmentedControl";
import { Text } from "@/ui/Text";

type Tab = "overview" | "questions" | "materials";

export default function SubjectDashboardScreen() {
  const router = useRouter();
  const { subjectId } = useLocalSearchParams<{ subjectId: string }>();
  const cards = useSubjectCards();
  const [tab, setTab] = useState<Tab>("overview");
  const name = cards.data?.find((c) => c.subject_id === subjectId)?.name ?? "Matéria";

  return (
    <Screen scroll>
      <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
      <Text variant="title">{name}</Text>
      <Button
        label="Começar estudo"
        onPress={() =>
          router.push({ pathname: "/aprender/foco", params: { subjectId } })
        }
      />
      {/* A IA é outra aba: `withAnchor` deixa o hub embaixo (ver o `_layout` da aba IA). */}
      <Button
        label="Criar com IA"
        variant="ghost"
        onPress={() => router.push(createForSubjectHref(subjectId), { withAnchor: true })}
      />
      <SegmentedControl
        options={[
          { value: "overview", label: "Visão geral" },
          { value: "questions", label: "Questões" },
          { value: "materials", label: "Materiais" },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "overview" ? <OverviewSection subjectId={subjectId} /> : null}
      {tab === "questions" ? <QuestionsSection subjectId={subjectId} /> : null}
      {tab === "materials" ? <MaterialsSection subjectId={subjectId} /> : null}
    </Screen>
  );
}
