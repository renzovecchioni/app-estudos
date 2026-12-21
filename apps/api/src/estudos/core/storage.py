"""Armazenamento de arquivos atras de uma interface, para trocar o disco local por S3 depois."""

import asyncio
import re
from functools import lru_cache
from pathlib import Path
from typing import Protocol

from estudos.core.config import get_settings

_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$")


class Storage(Protocol):
    async def put(self, key: str, data: bytes) -> None: ...

    async def get(self, key: str) -> bytes:
        """Levanta FileNotFoundError se a chave nao existe."""
        ...

    async def delete(self, key: str) -> None:
        """Idempotente: apagar o que nao existe nao e erro."""
        ...

    async def exists(self, key: str) -> bool: ...


def validate_key(key: str) -> str:
    """Chave relativa e simples: sem `..`, sem `//`, sem barra inicial, sem espacos."""
    if not _KEY_RE.fullmatch(key) or any(part in ("", "..", ".") for part in key.split("/")):
        raise ValueError(f"chave de storage invalida: {key!r}")
    return key


class LocalDiskStorage:
    def __init__(self, root: Path) -> None:
        self._root = root.resolve()

    def _path(self, key: str) -> Path:
        path = (self._root / validate_key(key)).resolve()
        if not path.is_relative_to(self._root):  # defesa extra contra links simbolicos
            raise ValueError(f"chave de storage invalida: {key!r}")
        return path

    async def put(self, key: str, data: bytes) -> None:
        path = self._path(key)

        def write() -> None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

        await asyncio.to_thread(write)

    async def get(self, key: str) -> bytes:
        return await asyncio.to_thread(self._path(key).read_bytes)

    async def delete(self, key: str) -> None:
        await asyncio.to_thread(self._path(key).unlink, missing_ok=True)

    async def exists(self, key: str) -> bool:
        return await asyncio.to_thread(self._path(key).is_file)


@lru_cache
def get_storage() -> Storage:
    return LocalDiskStorage(Path(get_settings().storage_local_dir))
