import type { Href } from "expo-router";

import type { TutorAsk } from "./tutorAsk";

/** Destinos da IA, tipados (`typedRoutes`) como em `features/comunidades/routes.ts`. */
export const hubHref = (): Href => "/ia";
export const tutorHref = (): Href => "/ia/tutor";
export const tutorChatHref = (id: string): Href => `/ia/tutor/${encodeURIComponent(id)}`;
export const privacyHref = (): Href => "/ia/privacidade";
export const createHref = (): Href => "/ia/criar";
export const generationHref = (id: string): Href => `/ia/criar/${encodeURIComponent(id)}`;
export const recordHref = (): Href => "/ia/gravar";
export const recordingNowHref = (): Href => "/ia/gravar/gravando";
export const recordingsHref = (): Href => "/ia/gravar/lista";
export const recordingHref = (id: string): Href => `/ia/gravar/${encodeURIComponent(id)}`;
/** "Criar material" a partir de uma aula pronta: a tela de criação recebe o `recording_id`. */
export const createFromRecordingHref = (id: string): Href => ({ pathname: "/ia/criar", params: { recording_id: id } });
/** Tutor com uma questão (ou texto) já escolhida em outra aba; a lista do Tutor lê os parâmetros. */
export const askTutorHref = (ask: TutorAsk): Href => ({
  pathname: "/ia/tutor",
  params: {
    ...(ask.questionId ? { question_id: ask.questionId } : {}),
    ...(ask.subjectId ? { subject_id: ask.subjectId } : {}),
    ...(ask.text ? { text: ask.text } : {}),
  },
});
/** "Criar com IA" a partir de uma matéria: a tela de criação a recebe já escolhida. */
export const createForSubjectHref = (subjectId: string): Href => ({ pathname: "/ia/criar", params: { subject_id: subjectId } });
