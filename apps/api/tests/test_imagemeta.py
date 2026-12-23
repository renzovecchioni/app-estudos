"""Remocao de metadados de imagem (Task 5b): funcoes puras, sem banco."""

import random
import time

import pytest

from estudos.core.imagemeta import InvalidImage, strip_image_metadata
from tests import imagens as im

JPEG = "image/jpeg"
PNG = "image/png"
WEBP = "image/webp"


def strip(data: bytes, mime: str) -> bytes:
    return strip_image_metadata(data, mime)


# --- JPEG ----------------------------------------------------------------------------------
def test_jpeg_removes_exif_xmp_iptc_and_comment():
    out = strip(im.make_jpeg_with_metadata(), JPEG)
    assert im.GPS not in out
    assert b"Exif" not in out and b"xmpmeta" not in out and b"Photoshop" not in out
    assert out == im.make_jpeg()  # JFIF, ICC, DQT, SOF, DHT, SOS e scan intactos, byte a byte


def test_jpeg_keeps_jfif_icc_and_scan_bytes():
    out = strip(im.make_jpeg_with_metadata(), JPEG)
    assert im.JFIF in out and im.ICC in out
    assert im.SCAN in out  # stuffing FF00 e reinicio FFD0 preservados


def test_jpeg_without_metadata_is_returned_identical():
    clean = im.make_jpeg()
    assert strip(clean, JPEG) == clean


def test_jpeg_is_idempotent():
    once = strip(im.make_jpeg_with_metadata(), JPEG)
    assert strip(once, JPEG) == once


def test_jpeg_removes_metadata_between_progressive_scans():
    data = im.make_progressive_jpeg((im.EXIF_APP1,))
    out = strip(data, JPEG)
    assert im.GPS not in out
    assert out == im.make_progressive_jpeg()


def test_jpeg_drops_trailing_bytes_after_eoi():
    # Depois do EOI cabem imagens extras (MPF) com EXIF proprio: nada disso e copiado.
    data = im.make_jpeg(tail=b"\xff\xd8" + im.EXIF_APP1 + b"\xff\xd9")
    out = strip(data, JPEG)
    assert out == im.make_jpeg() and im.GPS not in out


def test_jpeg_accepts_fill_bytes_before_a_marker():
    data = im.make_jpeg()
    data = data.replace(im.DQT, b"\xff\xff" + im.DQT, 1)
    assert strip(data, JPEG) == im.make_jpeg()


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param(b"\xff\xd8", id="so-soi"),
        pytest.param(b"\xff\xd8\xff", id="marcador-cortado"),
        pytest.param(b"\xff\xd8\xff\xe1", id="sem-tamanho"),
        pytest.param(b"\xff\xd8\xff\xe1\x00", id="tamanho-pela-metade"),
        pytest.param(b"\xff\xd8\xff\xe1\x00\x01abc", id="tamanho-menor-que-2"),
        pytest.param(b"\xff\xd8\xff\xe1\xff\xffabc", id="tamanho-maior-que-o-arquivo"),
        pytest.param(b"\xff\xd8" + b"\x00" * 64, id="lixo-apos-soi"),
        pytest.param(b"\xff\xd8\xff\xd9", id="eoi-antes-da-imagem"),
        pytest.param(im.make_jpeg()[:-2], id="sem-eoi"),
        pytest.param(im.make_jpeg()[:-1], id="eoi-pela-metade"),
        pytest.param(im.make_jpeg().replace(im.SOF0, b""), id="sem-sof"),
        pytest.param(im.make_jpeg().replace(im.SOS + im.SCAN, b""), id="sem-sos"),
        pytest.param(b"\xff\xd8" + im.JFIF + b"\xff\xd8" + im.DQT, id="segundo-soi"),
    ],
)
def test_jpeg_malformed_is_invalid(bad):
    with pytest.raises(InvalidImage):
        strip(bad, JPEG)


def test_jpeg_truncated_in_the_middle_of_a_segment_is_invalid():
    data = im.make_jpeg_with_metadata()
    cut = data.index(im.EXIF_APP1) + 10
    with pytest.raises(InvalidImage):
        strip(data[:cut], JPEG)


def test_jpeg_without_soi_is_invalid():
    with pytest.raises(InvalidImage):
        strip(b"\x00" + im.make_jpeg(), JPEG)


def test_jpeg_allowlist_drops_every_other_app_segment():
    dropped = (
        im.APP11_C2PA,
        im.APP3_META,
        im.APP4_VENDOR,
        im.APP12_PICTURE_INFO,
        im.APP15_VENDOR,
        im.APP2_MPF,
        im.APP2_FPXR,
        im.JFXX,
        im.APP0_OTHER,
        im.APP1_OTHER,
        im.APP14_OTHER,
    )
    data = im.make_jpeg(dropped[:5] + (im.ADOBE,) + dropped[5:])
    out = strip(data, JPEG)
    assert im.GPS not in out
    for marker in (b"jumb", b"Meta", b"serial", b"Ducky", b"vendor", b"MPF", b"FPXR", b"JFXX"):
        assert marker not in out
    # JFIF (APP0), ICC (APP2) e Adobe (APP14) ficam, byte a byte e na mesma ordem.
    assert out == im.make_jpeg((im.ADOBE,))
    assert im.JFIF in out and im.ICC in out and im.ADOBE in out


@pytest.mark.parametrize(
    "segment",
    [im.APP11_C2PA, im.APP3_META, im.APP12_PICTURE_INFO, im.JFXX, im.APP2_MPF],
    ids=["app11", "app3", "app12", "jfxx", "mpf"],
)
def test_jpeg_each_unlisted_segment_is_dropped_between_scans_too(segment):
    out = strip(im.make_progressive_jpeg((segment,)), JPEG)
    assert im.GPS not in out and out == im.make_progressive_jpeg()


def test_jpeg_allowlist_keeps_structural_markers():
    dri = im.jpeg_segment(0xDD, b"\x00\x10")
    dnl = im.jpeg_segment(0xDC, b"\x00\x08")
    dac = im.jpeg_segment(0xCC, b"\x00\x01")
    exp = im.jpeg_segment(0xDF, b"\x11")
    data = im.make_jpeg((dri, dac, exp)).replace(im.EOI, dnl + im.EOI)
    # DNL aparece depois do scan (fora do SOS): marcador estrutural, mantido.
    assert strip(data, JPEG) == data


# --- PNG -----------------------------------------------------------------------------------
def test_png_removes_exif_text_chunks_and_time():
    out = strip(im.make_png_with_metadata(), PNG)
    assert im.GPS not in out
    for kind in (b"eXIf", b"tEXt", b"zTXt", b"iTXt", b"tIME"):
        assert kind not in out
    assert out == im.make_png()  # IHDR, iCCP, IDAT e IEND intactos


def test_png_without_metadata_is_returned_identical():
    clean = im.make_png()
    assert strip(clean, PNG) == clean


def test_png_is_idempotent():
    once = strip(im.make_png_with_metadata(), PNG)
    assert strip(once, PNG) == once


def test_png_drops_trailing_bytes_after_iend():
    out = strip(im.make_png() + b"extra " + im.GPS, PNG)
    assert out == im.make_png()


def test_png_allowlist_drops_c2pa_and_private_chunks_and_keeps_rendering_ones():
    data = im.make_png((im.PNG_CABX, im.PNG_CICP, im.PNG_PRIVATE, im.PNG_GAMA, im.PNG_PHYS))
    out = strip(data, PNG)
    assert im.GPS not in out and b"caBX" not in out and b"prVt" not in out
    assert out == im.make_png((im.PNG_CICP, im.PNG_GAMA, im.PNG_PHYS))  # intactos, mesma ordem


def test_png_animation_chunks_are_dropped_together():
    # Decisao: APNG vira PNG estatico (primeiro quadro = IDAT intacto). Nunca sobra fcTL/fdAT
    # sem acTL (nem o contrario).
    data = (
        im.PNG_SIGNATURE
        + im.PNG_IHDR
        + im.PNG_ACTL
        + im.PNG_FCTL
        + im.PNG_IDAT
        + im.png_chunk(b"fcTL", im.PNG_FCTL[8:-4])
        + im.PNG_FDAT
        + im.PNG_IEND
    )
    out = strip(data, PNG)
    for kind in (b"acTL", b"fcTL", b"fdAT"):
        assert kind not in out
    assert out == im.PNG_SIGNATURE + im.PNG_IHDR + im.PNG_IDAT + im.PNG_IEND


def test_png_unknown_critical_chunk_is_invalid():
    with pytest.raises(InvalidImage):
        strip(im.make_png((im.PNG_UNKNOWN_CRITICAL,)), PNG)


def test_png_plte_and_trns_are_kept():
    plte = im.png_chunk(b"PLTE", b"\x00\x00\x00\xff\xff\xff")
    trns = im.png_chunk(b"tRNS", b"\x00\xff")
    data = im.make_png((plte, trns))
    assert strip(data, PNG) == data


def _png(*chunks: bytes) -> bytes:
    return im.PNG_SIGNATURE + b"".join(chunks)


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param(b"", id="vazio"),
        pytest.param(im.PNG_SIGNATURE, id="so-assinatura"),
        pytest.param(b"\x89PNG\r\n\x1a", id="assinatura-curta"),
        pytest.param(_png(im.PNG_IDAT, im.PNG_IEND), id="sem-ihdr-primeiro"),
        pytest.param(_png(im.PNG_IHDR, im.PNG_IDAT), id="sem-iend"),
        pytest.param(_png(im.PNG_IHDR, im.PNG_IDAT, im.PNG_IEND[:-1]), id="iend-truncado"),
        pytest.param(
            _png(im.PNG_IHDR, b"\x7f\xff\xff\xffIDAT" + b"\x00" * 8, im.PNG_IEND),
            id="chunk-com-tamanho-gigante",
        ),
        pytest.param(
            _png(im.PNG_IHDR, b"\xff\xff\xff\xffIDAT" + b"\x00" * 8, im.PNG_IEND),
            id="chunk-com-tamanho-4gib",
        ),
        pytest.param(
            _png(im.PNG_IHDR, im.PNG_IDAT[:-1] + b"\x00", im.PNG_IEND), id="crc-incorreto"
        ),
        pytest.param(_png(im.PNG_IHDR, im.PNG_IHDR, im.PNG_IEND), id="ihdr-duplicado"),
        pytest.param(
            _png(im.PNG_IHDR, b"\x00\x00\x00\x00\x01\x02\x03\x04\x00\x00\x00\x00", im.PNG_IEND),
            id="tipo-de-chunk-invalido",
        ),
    ],
)
def test_png_malformed_is_invalid(bad):
    with pytest.raises(InvalidImage):
        strip(bad, PNG)


def test_png_corrupt_crc_of_a_removed_chunk_is_still_invalid():
    corrupt = im.PNG_TEXT[:-1] + bytes([im.PNG_TEXT[-1] ^ 0xFF])
    with pytest.raises(InvalidImage):
        strip(im.make_png((corrupt,)), PNG)


# --- WebP ----------------------------------------------------------------------------------
def test_webp_removes_exif_and_xmp_and_fixes_flags_and_size():
    out = strip(im.make_webp_with_metadata(), WEBP)
    assert im.GPS not in out and b"EXIF" not in out and b"XMP " not in out
    assert out == im.make_webp_clean()
    assert int.from_bytes(out[4:8], "little") == len(out) - 8  # tamanho RIFF bate
    flags = out[20]  # primeiro byte dos dados do VP8X
    assert flags & 0x08 == 0 and flags & 0x04 == 0
    assert flags & 0x20  # a flag de ICC continua


def test_webp_keeps_icc_and_image_chunks_byte_for_byte():
    out = strip(im.make_webp_with_metadata(), WEBP)
    assert im.WEBP_ICCP in out and im.WEBP_IMAGE in out  # inclui o byte de padding do VP8L


def test_webp_without_vp8x_and_without_metadata_is_returned_identical():
    clean = im.make_webp()
    assert strip(clean, WEBP) == clean


def test_webp_allowlist_drops_unknown_exif_and_xmp_and_keeps_the_rest():
    data = im.riff_file(
        im.vp8x(0x20 | 0x10 | 0x08 | 0x04),
        im.WEBP_ICCP,
        im.WEBP_UNKNOWN,
        im.WEBP_ALPH,
        im.WEBP_IMAGE,
        im.WEBP_EXIF,
        im.WEBP_XMP,
        im.riff_chunk(b"abcd", b"x"),
    )
    out = strip(data, WEBP)
    assert im.GPS not in out and b"JUNK" not in out and b"abcd" not in out
    assert out == im.riff_file(im.vp8x(0x20 | 0x10), im.WEBP_ICCP, im.WEBP_ALPH, im.WEBP_IMAGE)
    assert int.from_bytes(out[4:8], "little") == len(out) - 8


def test_webp_icc_flag_follows_the_iccp_chunk():
    # Flag ligada sem ICCP: desliga. ICCP sem a flag: liga.
    no_chunk = strip(im.riff_file(im.vp8x(0x20), im.WEBP_IMAGE), WEBP)
    assert no_chunk == im.riff_file(im.vp8x(0x00), im.WEBP_IMAGE)
    no_flag = strip(im.riff_file(im.vp8x(0x00), im.WEBP_ICCP, im.WEBP_IMAGE), WEBP)
    assert no_flag == im.riff_file(im.vp8x(0x20), im.WEBP_ICCP, im.WEBP_IMAGE)


def test_webp_animation_chunks_are_kept_whole():
    data = im.riff_file(im.vp8x(0x02), im.WEBP_ANIM, im.WEBP_ANMF, im.WEBP_ANMF)
    assert strip(data, WEBP) == data


def test_webp_is_idempotent():
    once = strip(im.make_webp_with_metadata(), WEBP)
    assert strip(once, WEBP) == once


def test_webp_metadata_chunk_with_odd_size_and_padding_is_removed():
    odd = im.riff_chunk(b"EXIF", b"abc" + im.GPS + b"!")  # tamanho impar -> padding
    assert len(odd) % 2 == 0
    data = im.riff_file(im.vp8x(0x08), im.WEBP_IMAGE, odd)
    out = strip(data, WEBP)
    assert out == im.riff_file(im.vp8x(0x00), im.WEBP_IMAGE)


def test_webp_drops_trailing_bytes_after_riff_size():
    out = strip(im.make_webp() + b"lixo " + im.GPS, WEBP)
    assert out == im.make_webp()


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param(b"", id="vazio"),
        pytest.param(b"RIFF", id="so-riff"),
        pytest.param(b"RIFF\x04\x00\x00\x00WEBP", id="sem-chunks"),
        pytest.param(im.make_webp()[:-1], id="truncado"),
        pytest.param(im.make_webp()[:20], id="truncado-no-chunk"),
        pytest.param(
            b"RIFF" + (10**6).to_bytes(4, "little") + im.make_webp()[8:],
            id="riff-maior-que-arquivo",
        ),
        pytest.param(b"RIFF\x02\x00\x00\x00WEBP", id="riff-menor-que-o-minimo"),
        pytest.param(b"RIFF" + im.make_webp()[4:8] + b"WAVE" + im.make_webp()[12:], id="nao-webp"),
        pytest.param(
            im.riff_file(b"VP8L\xff\xff\xff\xffabc"), id="chunk-com-tamanho-maior-que-o-arquivo"
        ),
        pytest.param(im.riff_file(im.WEBP_EXIF), id="primeiro-chunk-nao-e-imagem"),
        pytest.param(
            im.riff_file(im.riff_chunk(b"VP8X", b"\x00" * 3), im.WEBP_IMAGE), id="vp8x-curto"
        ),
    ],
)
def test_webp_malformed_is_invalid(bad):
    with pytest.raises(InvalidImage):
        strip(bad, WEBP)


# --- Geral ---------------------------------------------------------------------------------
@pytest.mark.parametrize("mime", ["application/pdf", "image/gif", "text/html", ""])
def test_other_mime_is_a_programming_error(mime):
    with pytest.raises(ValueError) as exc:
        strip(im.make_png(), mime)
    assert not isinstance(exc.value, InvalidImage)


# --- Entrada hostil: tempo e excecoes ------------------------------------------------------
MIB10 = 10 * 1024 * 1024
HOSTILE = {
    "soi+zeros": (b"\xff\xd8" + b"\x00" * MIB10, JPEG),
    "soi+ff": (b"\xff\xd8" + b"\xff" * MIB10, JPEG),
    "soi+segmentos-vazios": (b"\xff\xd8" + b"\xff\xe0\x00\x02" * (MIB10 // 4), JPEG),
    "soi+segmentos-com-fill": (b"\xff\xd8" + b"\xff\xff\xff\xfe\x00\x02" * (MIB10 // 6), JPEG),
    "soi+aleatorio": (b"\xff\xd8" + random.Random(1).randbytes(MIB10), JPEG),
    "scan-de-ff00-sem-eoi": (
        b"\xff\xd8" + im.DQT + im.SOF0 + im.SOS + b"\xff\x00" * (MIB10 // 2),
        JPEG,
    ),
    "scan-de-ffff-sem-eoi": (
        b"\xff\xd8" + im.DQT + im.SOF0 + im.SOS + b"\xff" * MIB10,
        JPEG,
    ),
    "scan-de-ffd0-sem-eoi": (
        b"\xff\xd8" + im.DQT + im.SOF0 + im.SOS + b"\xff\xd0" * (MIB10 // 2),
        JPEG,
    ),
    "scan-de-marcadores-curtos": (
        b"\xff\xd8" + im.DQT + im.SOF0 + im.SOS + b"\xff\xe1\x00\x02" * (MIB10 // 4) + im.EOI,
        JPEG,
    ),
    "png-de-chunks-vazios": (
        im.PNG_SIGNATURE + im.PNG_IHDR + im.png_chunk(b"IDAT") * (MIB10 // 12),
        PNG,
    ),
    "png-aleatorio": (im.PNG_SIGNATURE + random.Random(2).randbytes(MIB10), PNG),
    "webp-de-chunks-vazios": (
        im.riff_file(im.WEBP_IMAGE, *([im.riff_chunk(b"JUNK", b"")] * (MIB10 // 8))),
        WEBP,
    ),
    "webp-aleatorio": (b"RIFF\xff\xff\xff\x00WEBP" + random.Random(3).randbytes(MIB10), WEBP),
}


@pytest.mark.parametrize("name", HOSTILE)
def test_hostile_ten_mib_input_is_fast_and_only_raises_invalid_image(name):
    data, mime = HOSTILE[name]
    start = time.perf_counter()
    try:
        out = strip(data, mime)
    except InvalidImage:
        pass
    else:
        assert len(out) <= len(data)
    assert time.perf_counter() - start < 2


def test_large_valid_jpeg_stays_linear_and_bounded():
    scan = random.Random(4).randbytes(MIB10 - 1024).replace(b"\xff", b"\xfe")
    data = im.make_jpeg((im.EXIF_APP1,), scan=scan)
    start = time.perf_counter()
    out = strip(data, JPEG)
    assert time.perf_counter() - start < 2
    assert out == im.make_jpeg(scan=scan)


# --- Fuzz: cortes e bytes alterados --------------------------------------------------------
SAMPLES = {
    "jpeg": (im.make_jpeg_with_metadata(), JPEG),
    "jpeg-progressivo": (im.make_progressive_jpeg((im.EXIF_APP1, im.COMMENT)), JPEG),
    "png": (im.make_png_with_metadata(), PNG),
    "webp": (im.make_webp_with_metadata(), WEBP),
    "webp-simples": (im.make_webp(), WEBP),
}


def _outcome_is_valid(data: bytes, mime: str) -> None:
    """Resultado so pode ser bytes (estaveis ao limpar de novo) ou `InvalidImage`."""
    try:
        out = strip(data, mime)
    except InvalidImage:
        return
    assert isinstance(out, bytes) and len(out) <= len(data)
    assert strip(out, mime) == out


@pytest.mark.parametrize("name", SAMPLES)
def test_fuzz_every_truncation_is_invalid(name):
    data, mime = SAMPLES[name]
    for cut in range(len(data)):
        with pytest.raises(InvalidImage):
            strip(data[:cut], mime)


@pytest.mark.parametrize("name", SAMPLES)
def test_fuzz_flipped_bytes_never_raise_anything_else(name):
    data, mime = SAMPLES[name]
    for i in range(len(data)):
        for value in (0x00, 0x01, 0x7F, 0x80, 0xFE, 0xFF, data[i] ^ 0x01, data[i] ^ 0x80):
            _outcome_is_valid(data[:i] + bytes([value]) + data[i + 1 :], mime)


@pytest.mark.parametrize("name", SAMPLES)
def test_fuzz_random_mutations_never_raise_anything_else(name):
    data, mime = SAMPLES[name]
    rng = random.Random(f"imagemeta-{name}")
    for _ in range(1500):
        buf = bytearray(data)
        for _ in range(rng.randint(1, 4)):
            buf[rng.randrange(len(buf))] = rng.randrange(256)
        if rng.random() < 0.3:
            del buf[rng.randrange(len(buf)) :]
        elif rng.random() < 0.3:
            buf[rng.randrange(len(buf)) : rng.randrange(len(buf))] = rng.randbytes(
                rng.randint(0, 9)
            )
        _outcome_is_valid(bytes(buf), mime)
