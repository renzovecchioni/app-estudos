import { buildQueue } from "@/session/queue";
import type { Today } from "@/api/types";

const base: Today = {
  subject_id: "s",
  exam_date: null,
  days_to_exam: null,
  exam_title: null,
  daily_minutes: 20,
  minutes: { review: 5, new: 10, correction: 5 },
  review: [],
  new: [],
  correction: [],
};

test("ordem: revisão, depois novas, depois correção", () => {
  const today: Today = {
    ...base,
    correction: [{ mistake_id: "m1", topic_id: "t3", topic_name: "Bayes", question_id: "q-c" }],
    new: [{ question_id: "q-n", topic_id: "t2" }],
    review: [{ topic_id: "t1", topic_name: "Condicional", due_at: "2026-12-20", question_id: "q-r" }],
  };
  expect(buildQueue(today).map((i) => [i.kind, i.questionId])).toEqual([
    ["review", "q-r"],
    ["new", "q-n"],
    ["correction", "q-c"],
  ]);
});

test("revisão sem questão disponível não entra na fila", () => {
  const today: Today = {
    ...base,
    review: [{ topic_id: "t1", topic_name: "X", due_at: "2026-12-20", question_id: null }],
  };
  expect(buildQueue(today)).toEqual([]);
});

test("a mesma questão não aparece duas vezes", () => {
  const today: Today = {
    ...base,
    review: [{ topic_id: "t1", topic_name: "X", due_at: "2026-12-20", question_id: "q1" }],
    new: [{ question_id: "q1", topic_id: "t1" }],
    correction: [{ mistake_id: "m", topic_id: "t1", topic_name: "X", question_id: "q1" }],
  };
  expect(buildQueue(today)).toHaveLength(1);
  expect(buildQueue(today)[0].kind).toBe("review");
});

test("traz o nome do assunto quando a API informa", () => {
  const today: Today = {
    ...base,
    correction: [{ mistake_id: "m", topic_id: "t1", topic_name: "Bayes", question_id: "q1" }],
  };
  expect(buildQueue(today)[0].topicName).toBe("Bayes");
});
