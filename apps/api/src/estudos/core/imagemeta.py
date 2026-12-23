"""Remocao de metadados de imagem (EXIF, XMP, IPTC, comentarios) no upload.

Fotos de camera trazem localizacao (GPS), modelo do aparelho e data. Esta funcao usa LISTA
BRANCA: so os segmentos/chunks conhecidos e necessarios para exibir a imagem sao copiados;
todo o resto (EXIF, XMP, IPTC, C2PA/JUMBF, MPF, notas de fabricante, desconhecidos) e descartado.
Nao recodifica os pixels (sem perda, sem dependencias) e valida a estrutura do arquivo.

Limites conhecidos:
- PDF NAO e limpo (autor, produtor e datas continuam no arquivo).
- A tag EXIF Orientation tambem some: uma foto que dependia dela pode aparecer girada. O
  seletor de imagens do app (Expo) ja devolve os pixels orientados.
- PNG animado (APNG) vira PNG estatico: acTL/fcTL/fdAT saem juntos e o primeiro quadro (IDAT)
  fica intacto. No WebP animado os chunks ANIM/ANMF sao mantidos.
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
_JPEG_SOF = frozenset(
    {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
)
# Marcadores estruturais mantidos: DHT, DAC, DQT, DRI, SOS, DNL, EXP (alem dos SOFn acima).
_JPEG_KEEP = _JPEG_SOF | frozenset({0xC4, 0xCC, 0xDB, 0xDD, 0xDA, 0xDC, 0xDF})
# APPn mantidos so quando o inicio do conteudo prova o que e (JFIF, perfil ICC, Adobe: sem o
# Adobe, imagens CMYK/YCCK mudam de cor). Qualquer outro APPn, COM e marcador desconhecido sai.
_JPEG_APP_KEEP = {0xE0: b"JFIF\x00", 0xE2: b"ICC_PROFILE\x00", 0xEE: b"Adobe"}
_FILL = re.compile(rb"\xff+")  # bytes de preenchimento antes de um marcador
# Dentro do scan, FF 00 (stuffing) e FF D0-D7 (reinicio) sao dados; qualquer outro FF xx e um
# marcador. O lookahead mantem a busca linear (sem retrocesso).
_SCAN_MARKER = re.compile(rb"\xff(?=[\x02-\xcf\xd8-\xfe])")


def _jpeg_keeps(marker: int, data: bytes, start: int, end: int) -> bool:
    """Lista branca de segmentos; `data[start:end]` e o conteudo do segmento."""
    if marker in _JPEG_KEEP:
        return True
    prefix = _JPEG_APP_KEEP.get(marker)
    return prefix is not None and data.startswith(prefix, start, end)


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
        if _jpeg_keeps(marker, data, pos + 2, end):
            out.append(bytes((0xFF, marker)))
            out.append(view[pos:end])
        if marker == 0xDA:
            in_scan = True
        pos = end
    raise InvalidImage("segmentos demais")


# --- PNG -----------------------------------------------------------------------------------
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_CRITICAL = frozenset({b"IHDR", b"PLTE", b"IDAT", b"IEND"})
# Chunks de renderizacao mantidos. Todo outro ancilar (eXIf, textos, tIME, caBX/C2PA, privados,
# animacao acTL/fcTL/fdAT, ...) e descartado; critico desconhecido invalida o arquivo.
_PNG_KEEP = _PNG_CRITICAL | frozenset(
    {
        b"tRNS",
        b"gAMA",
        b"cHRM",
        b"sRGB",
        b"iCCP",
        b"sBIT",
        b"pHYs",
        b"bKGD",
        b"cICP",
        b"mDCv",
        b"cLLi",
    }
)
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
        if kind in _PNG_KEEP:
            out.append(view[pos:end])
        elif not kind[0] & 0x20:  # bit 5 da 1a letra: minuscula = ancilar, maiuscula = critico
            raise InvalidImage("chunk PNG critico desconhecido")
        if kind == b"IEND":  # o que vier depois e descartado
            if length != 0:
                raise InvalidImage("IEND com dados")
            return b"".join(out)
        first = False
        pos = end
    raise InvalidImage("chunks demais")


# --- WebP ----------------------------------------------------------------------------------
_WEBP_IMAGE = frozenset({b"VP8 ", b"VP8L", b"VP8X"})
# Chunks de nivel superior mantidos (ANMF inteiro: EXIF/XMP so existem no nivel superior).
_WEBP_KEEP = _WEBP_IMAGE | frozenset({b"ALPH", b"ANIM", b"ANMF", b"ICCP"})
_VP8X_EXIF_AND_XMP = 0x08 | 0x04
_VP8X_ICC = 0x20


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
    vp8x: tuple[bytes, int, memoryview] | None = None  # (cabecalho, flags, resto dos dados)
    has_icc = False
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
            vp8x = (bytes(view[pos:body]), data[body], view[body + 1 : padded_end])
        elif kind in _WEBP_KEEP and (kind != b"ICCP" or vp8x is not None):
            out.append(view[pos:padded_end])
            kept += padded_end - pos
            has_icc = has_icc or kind == b"ICCP"
            if padded_end == end and size & 1:
                out.append(b"\x00")
                kept += 1
        pos = padded_end
    else:
        raise InvalidImage("chunks demais")
    if vp8x is not None:
        head, flags, rest = vp8x
        # EXIF e XMP nunca sobrevivem; a flag de ICC acompanha a presenca do chunk ICCP.
        flags &= ~(_VP8X_EXIF_AND_XMP | _VP8X_ICC)
        if has_icc:
            flags |= _VP8X_ICC
        out.insert(0, head + bytes((flags,)) + bytes(rest))
        kept += len(out[0])
    if kept == 0:
        raise InvalidImage("WebP sem chunks")
    return b"RIFF" + struct.pack("<I", 4 + kept) + b"WEBP" + b"".join(out)
