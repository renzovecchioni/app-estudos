import { useQuery } from "@tanstack/react-query";

import { api } from "./client";
import type { SubjectCard } from "./types";

export const learnKeys = {
  cards: ["learn", "subjects"] as const,
};

export const useSubjectCards = () =>
  useQuery({ queryKey: learnKeys.cards, queryFn: () => api<SubjectCard[]>("/learn/subjects") });
