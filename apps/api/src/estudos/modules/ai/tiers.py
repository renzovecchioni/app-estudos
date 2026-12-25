"""Tarefa de IA -> camada de custo. O id do modelo de cada camada vem do `config`."""

from estudos.modules.ai.providers.base import Tier

TASK_TIERS: dict[str, Tier] = {
    "tutor": "capable",
    "generation_summary": "capable",
    "generation_guide": "capable",
    "generation_exam_review": "capable",
    "generation_exercises": "capable",
    "generation_simulado": "capable",
    "generation_flashcards": "cheap",
    "generation_mindmap": "cheap",
    "recording_summary": "capable",
    "json_repair": "cheap",
}


def tier_for(task: str) -> Tier:
    """Camada da tarefa; `KeyError` para tarefa desconhecida."""
    return TASK_TIERS[task]
