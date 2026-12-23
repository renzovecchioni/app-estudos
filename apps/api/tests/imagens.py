"""Imagens sinteticas MINIMAS e estruturalmente validas para os testes (JPEG, PNG e WebP).

Os arquivos nao sao fotos de verdade: so respeitam a estrutura de segmentos/chunks que
`core/imagemeta` percorre. Servem tambem de base para montar versoes com metadados.
"""

import struct
import zlib

GPS = b"GPS:-23.5505,-46.6333"  # texto reconhecivel: nao pode sobreviver a limpeza


# --- JPEG ----------------------------------------------------------------------------------
def jpeg_segment(marker: int, payload: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload


EXIF_APP1 = jpeg_segment(0xE1, b"Exif\x00\x00" + GPS)
XMP_APP1 = jpeg_segment(
    0xE1, b"http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta>" + GPS + b"</x:xmpmeta>"
)
IPTC_APP13 = jpeg_segment(0xED, b"Photoshop 3.0\x00" + GPS)
COMMENT = jpeg_segment(0xFE, b"comentario " + GPS)
JFIF = jpeg_segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
ICC = jpeg_segment(0xE2, b"ICC_PROFILE\x00\x01\x01" + b"\x07" * 24)
# Segmentos que a lista branca descarta (todos com texto reconhecivel) e o unico APP14 mantido.
APP11_C2PA = jpeg_segment(0xEB, b"JP\x00\x00jumb c2pa exif " + GPS)
APP3_META = jpeg_segment(0xE3, b"Meta\x00\x00" + GPS)
APP4_VENDOR = jpeg_segment(0xE4, b"serial 12345 " + GPS)
APP12_PICTURE_INFO = jpeg_segment(0xEC, b"Ducky\x00 Picture Info " + GPS)
APP15_VENDOR = jpeg_segment(0xEF, b"vendor " + GPS)
APP2_MPF = jpeg_segment(0xE2, b"MPF\x00" + GPS)
APP2_FPXR = jpeg_segment(0xE2, b"FPXR\x00" + GPS)
JFXX = jpeg_segment(0xE0, b"JFXX\x00\x10" + GPS)
APP0_OTHER = jpeg_segment(0xE0, b"AVI1\x00" + GPS)
APP1_OTHER = jpeg_segment(0xE1, b"qualquer coisa " + GPS)
ADOBE = jpeg_segment(0xEE, b"Adobe\x00\x64\x00\x00\x00\x00\x02")
APP14_OTHER = jpeg_segment(0xEE, b"Outro " + GPS)
DQT = jpeg_segment(0xDB, b"\x00" + bytes(range(1, 65)))
SOF0 = jpeg_segment(0xC0, b"\x08\x00\x08\x00\x08\x01\x01\x11\x00")
DHT = jpeg_segment(0xC4, b"\x00" + b"\x01" + b"\x00" * 15 + b"\x00")
SOS = jpeg_segment(0xDA, b"\x01\x01\x00\x00\x3f\x00")
# Dados da imagem: byte stuffing (FF 00) e marcador de reinicio (FF D0) fazem parte do scan.
SCAN = b"\x12\x34\xff\x00\x56\xff\xd0\x78\x9a"
EOI = b"\xff\xd9"


def make_jpeg(extras: tuple[bytes, ...] = (), scan: bytes = SCAN, tail: bytes = b"") -> bytes:
    """JPEG minimo valido; `extras` (ex.: EXIF) entram logo depois do JFIF e do ICC."""
    return b"\xff\xd8" + JFIF + ICC + b"".join(extras) + DQT + SOF0 + DHT + SOS + scan + EOI + tail


def make_jpeg_with_metadata() -> bytes:
    return make_jpeg((EXIF_APP1, XMP_APP1, IPTC_APP13, COMMENT))


def make_progressive_jpeg(extras_between_scans: tuple[bytes, ...] = ()) -> bytes:
    """Dois scans separados por DHT (e, se pedido, metadados no meio)."""
    return (
        b"\xff\xd8"
        + JFIF
        + DQT
        + jpeg_segment(0xC2, b"\x08\x00\x08\x00\x08\x01\x01\x11\x00")
        + DHT
        + SOS
        + SCAN
        + b"".join(extras_between_scans)
        + DHT
        + SOS
        + b"\x9a\xbc"
        + EOI
    )


# --- PNG -----------------------------------------------------------------------------------
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def png_chunk(kind: bytes, data: bytes = b"") -> bytes:
    crc = zlib.crc32(kind + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)


PNG_IHDR = png_chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0))
PNG_ICCP = png_chunk(b"iCCP", b"perfil\x00\x00" + zlib.compress(b"icc"))
PNG_IDAT = png_chunk(b"IDAT", zlib.compress(b"\x00\x80"))
PNG_IEND = png_chunk(b"IEND")
PNG_EXIF = png_chunk(b"eXIf", b"MM\x00*" + GPS)
PNG_TEXT = png_chunk(b"tEXt", b"Comment\x00" + GPS)
PNG_ZTXT = png_chunk(b"zTXt", b"Comment\x00\x00" + zlib.compress(GPS))
PNG_ITXT = png_chunk(b"iTXt", b"XML:com.adobe.xmp\x00\x00\x00\x00\x00" + GPS)
PNG_TIME = png_chunk(b"tIME", struct.pack(">HBBBBB", 2026, 12, 23, 10, 0, 0))


def make_png(extras: tuple[bytes, ...] = ()) -> bytes:
    """PNG 1x1 cinza decodificavel; `extras` entram entre o IHDR e o IDAT."""
    return PNG_SIGNATURE + PNG_IHDR + PNG_ICCP + b"".join(extras) + PNG_IDAT + PNG_IEND


PNG_CABX = png_chunk(b"caBX", b"jumb c2pa " + GPS)
PNG_PRIVATE = png_chunk(b"prVt", b"privado " + GPS)  # ancilar desconhecido (1a letra minuscula)
PNG_UNKNOWN_CRITICAL = png_chunk(b"XTRA", b"critico desconhecido")
PNG_CICP = png_chunk(b"cICP", b"\x01\x0d\x00\x01")
PNG_GAMA = png_chunk(b"gAMA", struct.pack(">I", 45455))
PNG_PHYS = png_chunk(b"pHYs", struct.pack(">IIB", 2835, 2835, 1))
PNG_ACTL = png_chunk(b"acTL", struct.pack(">II", 2, 0))
PNG_FCTL = png_chunk(b"fcTL", struct.pack(">IIIIIHHBB", 0, 1, 1, 0, 0, 1, 10, 0, 0))
PNG_FDAT = png_chunk(b"fdAT", struct.pack(">I", 1) + zlib.compress(b"\x00\x80"))


def make_png_with_metadata() -> bytes:
    return make_png((PNG_EXIF, PNG_TEXT, PNG_ZTXT, PNG_ITXT, PNG_TIME))


# --- WebP ----------------------------------------------------------------------------------
# 1x1 sem perdas (13 bytes de dados: chunk de tamanho impar, com 1 byte de padding).
VP8L_DATA = bytes.fromhex("2f000000100710111188 88fe07".replace(" ", ""))


def riff_chunk(kind: bytes, data: bytes) -> bytes:
    return kind + struct.pack("<I", len(data)) + data + (b"\x00" if len(data) % 2 else b"")


def riff_file(*chunks: bytes) -> bytes:
    body = b"WEBP" + b"".join(chunks)
    return b"RIFF" + struct.pack("<I", len(body)) + body


def vp8x(flags: int) -> bytes:
    return riff_chunk(b"VP8X", bytes([flags]) + b"\x00\x00\x00" + b"\x00\x00\x00" + b"\x00\x00\x00")


WEBP_IMAGE = riff_chunk(b"VP8L", VP8L_DATA)
WEBP_ICCP = riff_chunk(b"ICCP", b"icc")
WEBP_EXIF = riff_chunk(b"EXIF", b"Exif\x00\x00" + GPS)
WEBP_XMP = riff_chunk(b"XMP ", b"<x:xmpmeta>" + GPS + b"</x:xmpmeta>")


WEBP_UNKNOWN = riff_chunk(b"JUNK", b"desconhecido " + GPS)
WEBP_ALPH = riff_chunk(b"ALPH", b"\x00\x01\x02")
WEBP_ANIM = riff_chunk(b"ANIM", b"\x00\x00\x00\x00\x00\x00")
# ANMF: posicao/tamanho/duracao (16 bytes) e depois o quadro (copiado inteiro).
WEBP_ANMF = riff_chunk(b"ANMF", b"\x00" * 16 + WEBP_IMAGE)


def make_webp() -> bytes:
    """WebP simples (so VP8L), sem VP8X."""
    return riff_file(WEBP_IMAGE)


def make_webp_with_metadata() -> bytes:
    """WebP estendido: VP8X com as flags de ICC (0x20), EXIF (0x08) e XMP (0x04)."""
    return riff_file(vp8x(0x20 | 0x08 | 0x04), WEBP_ICCP, WEBP_IMAGE, WEBP_EXIF, WEBP_XMP)


def make_webp_clean() -> bytes:
    """O mesmo arquivo sem os chunks de metadados e com as flags de EXIF/XMP zeradas."""
    return riff_file(vp8x(0x20), WEBP_ICCP, WEBP_IMAGE)
