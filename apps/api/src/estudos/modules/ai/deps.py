"""Dependencias do FastAPI para os provedores de IA e traducao dos erros deles para HTTP."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, HTTPException, status

from estudos.core.config import Settings, get_settings
from estudos.core.storage import Storage, get_storage
from estudos.modules.ai.providers.base import (
    LLMProvider,
    ProviderError,
    ProviderTimeout,
    ProviderUnavailable,
    Transcriber,
)
from estudos.modules.ai.providers.registry import get_llm_provider, get_transcriber_provider

SettingsDep = Annotated[Settings, Depends(get_settings)]
StorageDep = Annotated[Storage, Depends(get_storage)]


@asynccontextmanager
async def provider_errors_to_http() -> AsyncIterator[None]:
    """As rotas envolvem nisto toda chamada ao provedor: 503, 504 ou 502 com mensagem fixa."""
    try:
        yield
    except ProviderUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, exc.message) from None
    except ProviderTimeout as exc:
        raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT, exc.message) from None
    except ProviderError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, exc.message) from None


# `async`: no event loop, duas requisicoes simultaneas nao criam dois provedores (dois limites).
async def get_llm(settings: SettingsDep) -> LLMProvider:
    async with provider_errors_to_http():
        return get_llm_provider(settings)


async def get_transcriber(settings: SettingsDep) -> Transcriber:
    async with provider_errors_to_http():
        return get_transcriber_provider(settings)


LLMDep = Annotated[LLMProvider, Depends(get_llm)]
TranscriberDep = Annotated[Transcriber, Depends(get_transcriber)]
