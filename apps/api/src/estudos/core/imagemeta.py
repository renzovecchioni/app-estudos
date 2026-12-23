"""Remocao de metadados de imagem (EXIF, XMP, IPTC, comentarios) no upload.

Fotos de camera trazem localizacao (GPS), modelo do aparelho e data. Esta funcao remove os
segmentos/chunks de metadados SEM recodificar os pixels (sem perda, sem dependencias) e valida
a estrutura do arquivo no caminho.

Limites conhecidos:
- PDF NAO e limpo (autor, produtor e datas continuam no arquivo).
- A tag EXIF Orientation tambem some: uma foto que dependia dela pode aparecer girada. O
  seletor de imagens do app (Expo) ja devolve os pixels orientados.
- Dados depois do fim da imagem (EOI do JPEG, IEND do PNG, tamanho RIFF do WebP) sao
  descartados: e onde ficam miniaturas e segundas imagens com EXIF proprio (ex.: MPF).

A entrada e hostil: todo tamanho lido do arquivo e conferido contra o que resta ANTES de ser
usado, todo laco avanca sempre (e tem teto de iteracoes) e qualquer inconsistencia levanta
`InvalidImage`; nunca IndexError, struct.error ou MemoryError.
"""

import re
import struct
import zlib

__all__ = ["InvalidImage", "strip_image_metadata"]

# Um arquivo de ate 10 MiB nunca precisa de tantos segmentos/chunks: o teto evita laco lento.
_MAX_PIECES = 100_000


class InvalidImage(ValueError):
    """Estrutura da imagem inconsistente (truncada, tamanhos errados, sem fim, etc.)."""


def strip_image_metadata(data: bytes, mime: str) -> bytes:
    """Devolve `data` sem metadados. `ValueError` (nao `InvalidImage`) para mime sem suporte."""
    if mime == "image/jpeg":
        return _strip_jpeg(data)
    if mime == "image/png":
        return _strip_png(data)
    if mime == "image/webp":
        return _strip_webp(data)
    raise ValueError(f"mime sem suporte para limpeza de metadados: {mime!r}")


# --- JPEG ----------------------------------------------------------------------------------
_JPEG_DROP = frozenset({0xE1, 0xED, 0xFE})  # APP1 (EXIF e XMP), APP13 (IPTC), COM
_JPEG_SOF = frozenset(
    {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
)
_FILL = re.compile(rb"\xff+")  # bytes de preenchimento antes de um marcador
# Dentro do scan, FF 00 (stuffing) e FF D0-D7 (reinicio) sao dados; qualquer outro FF xx e um
# marcador. O lookahead mantem a busca linear (sem retrocesso).
_SCAN_MARKER = re.compile(rb"\xff(?=[\x02-\xcf\xd8-\xfe])")


def _strip_jpeg(data: bytes) -> bytes:
    n = len(data)
    if n < 4 or data[:2] != b"\xff\xd8":
        raise InvalidImage("JPEG sem SOI")
    view = memoryview(data)
    out: list[bytes | memoryview] = [b"\xff\xd8"]
    pos = 2
    in_scan = False
    saw_sof = False
    for _ in range(_MAX_PIECES):
        if in_scan:
            # Copia os dados do scan ate o proximo marcador, sem interpreta-los.
            found = _SCAN_MARKER.search(data, pos)
            if found is None:
                raise InvalidImage("JPEG sem EOI")
            out.append(view[pos : found.start()])
            marker_at = found.start() + 1
        else:
            fill = _FILL.match(data, pos)
            if fill is None or fill.end() >= n:
                raise InvalidImage("marcador JPEG esperado")
            marker_at = fill.end()
        marker = data[marker_at]
        pos = marker_at + 1
        if marker == 0xD9:  # EOI: fim da imagem; o que vier depois e descartado
            if not in_scan:
                raise InvalidImage("JPEG sem dados de imagem")
            out.append(b"\xff\xd9")
            return b"".join(out)
        if marker == 0x00 or marker == 0xD8 or marker == 0x01 or 0xD0 <= marker <= 0xD7:
            raise InvalidImage("marcador JPEG fora de lugar")
        if pos + 2 > n:
            raise InvalidImage("segmento JPEG truncado")
        (length,) = struct.unpack_from(">H", data, pos)
        end = pos + length
        if length < 2 or end > n:
            raise InvalidImage("tamanho de segmento JPEG invalido")
        if marker == 0xDA and not saw_sof:
            raise InvalidImage("JPEG sem SOF antes do scan")
        if marker in _JPEG_SOF:
            saw_sof = True
        if marker not in _JPEG_DROP:
            out.append(bytes((0xFF, marker)))
            out.append(view[pos:end])
        if marker == 0xDA:
            in_scan = True
        pos = end
    raise InvalidImage("segmentos demais")


# --- PNG -----------------------------------------------------------------------------------
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_DROP = frozenset({b"eXIf", b"tEXt", b"zTXt", b"iTXt", b"tIME"})
_PNG_TYPE = re.compile(rb"[A-Za-z]{4}")


def _strip_png(data: bytes) -> bytes:
    n = len(data)
    if data[:8] != _PNG_SIGNATURE:
        raise InvalidImage("PNG sem assinatura")
    view = memoryview(data)
    out: list[bytes | memoryview] = [_PNG_SIGNATURE]
    pos = 8
    first = True
    for _ in range(_MAX_PIECES):
        if n - pos < 12:  # tamanho(4) + tipo(4) + CRC(4)
            raise InvalidImage("PNG sem IEND")
        (length,) = struct.unpack_from(">I", data, pos)
        if length > n - pos - 12:
            raise InvalidImage("chunk PNG maior que o arquivo")
        kind = data[pos + 4 : pos + 8]
        if _PNG_TYPE.fullmatch(kind) is None:
            raise InvalidImage("tipo de chunk PNG invalido")
        if first != (kind == b"IHDR") or (first and length != 13):
            raise InvalidImage("IHDR deve ser o primeiro chunk (e unico), com 13 bytes")
        data_end = pos + 8 + length
        (crc,) = struct.unpack_from(">I", data, data_end)
        if zlib.crc32(view[pos + 4 : data_end]) != crc:
            raise InvalidImage("CRC de chunk PNG incorreto")
        end = data_end + 4
        if kind not in _PNG_DROP:
            out.append(view[pos:end])
        if kind == b"IEND":  # o que vier depois e descartado
            if length != 0:
                raise InvalidImage("IEND com dados")
            return b"".join(out)
        first = False
        pos = end
    raise InvalidImage("chunks demais")


# --- WebP ----------------------------------------------------------------------------------
_WEBP_DROP = frozenset({b"EXIF", b"XMP "})
_WEBP_IMAGE = frozenset({b"VP8 ", b"VP8L", b"VP8X"})
_VP8X_EXIF_AND_XMP = 0x08 | 0x04


def _strip_webp(data: bytes) -> bytes:
    n = len(data)
    if n < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise InvalidImage("WebP sem cabecalho RIFF/WEBP")
    (riff_size,) = struct.unpack_from("<I", data, 4)
    if riff_size < 4 or riff_size > n - 8:
        raise InvalidImage("tamanho RIFF inconsistente")
    stop = 8 + riff_size  # o que vier depois do tamanho declarado e descartado
    view = memoryview(data)
    out: list[bytes | memoryview] = []
    pos = 12
    kept = 0
    for index in range(_MAX_PIECES):
        if pos == stop:
            break
        if stop - pos < 8:
            raise InvalidImage("chunk WebP truncado")
        kind = data[pos : pos + 4]
        (size,) = struct.unpack_from("<I", data, pos + 4)
        if size > stop - pos - 8:
            raise InvalidImage("chunk WebP maior que o arquivo")
        body = pos + 8
        end = body + size
        padded_end = end + (size & 1)
        if padded_end > stop:  # padding ausente: so aceito se o chunk e o ultimo
            if end != stop:
                raise InvalidImage("chunk WebP truncado")
            padded_end = end
        if index == 0 and kind not in _WEBP_IMAGE:
            raise InvalidImage("primeiro chunk WebP nao e de imagem")
        if kind == b"VP8X":
            if index != 0 or size < 10:
                raise InvalidImage("VP8X invalido")
            flags = data[body] & ~_VP8X_EXIF_AND_XMP
            piece = bytes(view[pos:body]) + bytes((flags,)) + bytes(view[body + 1 : padded_end])
            out.append(piece)
            kept += len(piece)
        elif kind not in _WEBP_DROP:
            piece = view[pos:padded_end]
            out.append(piece)
            kept += len(piece)
            if padded_end == end and size & 1:
                out.append(b"\x00")
                kept += 1
        pos = padded_end
    else:
        raise InvalidImage("chunks demais")
    if kept == 0:
        raise InvalidImage("WebP sem chunks")
    return b"RIFF" + struct.pack("<I", 4 + kept) + b"WEBP" + b"".join(out)
