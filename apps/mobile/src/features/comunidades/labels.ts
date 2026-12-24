import type { CommunityCategory, CommunityVisibility, JoinPolicy, Role } from "@/api/types";

export const CATEGORY_LABEL: Record<CommunityCategory, string> = {
  enem: "ENEM",
  vestibular: "Vestibular",
  concurso: "Concurso",
  faculdade: "Faculdade",
  escola: "Escola",
  idiomas: "Idiomas",
  tecnologia: "Tecnologia",
  outro: "Outro",
};

export const VISIBILITY_LABEL: Record<CommunityVisibility, string> = { public: "Pública", private: "Privada" };

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Administrador",
  moderator: "Moderador",
  member: "Membro",
};

export const JOIN_POLICY_LABEL: Record<JoinPolicy, string> = {
  open: "Entrada livre",
  approval: "Entrada com aprovação",
  invite: "Só por convite",
};
