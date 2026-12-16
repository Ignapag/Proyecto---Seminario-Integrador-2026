"""Referencias al catálogo vigente: productos sin equivalencias semánticas y extras por nombre."""

import re
import unicodedata


def normalizar(texto):
    """Normaliza texto para comparar: minúsculas, sin tildes, espacios simples y sin signos finales.
    """
    return " ".join("".join(
        c for c in unicodedata.normalize("NFD", texto.casefold())
        if unicodedata.category(c) != "Mn"
    ).split()).strip(" .!¡?¿")


def _coincide_descripcion(producto, buscado):
    """Indica si la descripción del producto contiene la frase buscada como palabras completas;
    exige al menos dos palabras significativas para evitar falsos positivos.
    """
    descripcion = producto.get("descripcion")
    if not isinstance(descripcion, str):
        return False
    genericas = {"de", "del", "la", "las", "el", "los", "un", "una", "con", "sin", "y"}
    if len([p for p in re.findall(r"\w+", buscado) if p not in genericas]) < 2:
        return False
    return bool(re.search(r"(?<!\w)" + re.escape(buscado) + r"(?!\w)", normalizar(descripcion)))


def coincidencias_productos(productos, referencia):
    """Busca productos del catálogo por nombre exacto, luego parcial y por último por descripción;
    devuelve la primera categoría con resultados.
    """
    buscado = normalizar(str(referencia or ""))
    if not buscado:
        return []
    exactas = [p for p in productos if normalizar(p.get("nombre", "")) == buscado]
    parciales = [p for p in productos if buscado in normalizar(p.get("nombre", ""))]
    return exactas or parciales or [p for p in productos if _coincide_descripcion(p, buscado)]


MAX_EXTRAS_SOLICITUD = 10
# Formas habituales de nombrar un agregado; se comparan contra el nombre real del ingrediente.
_SINONIMOS_EXTRA = {
    "carne": "medallon", "medallon": "medallon", "medallones": "medallon",
    "hamburguesa": "medallon", "queso": "cheddar", "cheddar": "cheddar",
    "bacon": "panceta", "panceta": "panceta",
}


def extras_validos(extras):
    """Estructura de extras pedida por el cliente: nombre del ingrediente y unidades extra por
    hamburguesa (0 retira el extra). Los nombres se resuelven contra la configuración del local.
    """
    return (
        isinstance(extras, list) and 1 <= len(extras) <= MAX_EXTRAS_SOLICITUD
        and all(
            isinstance(e, dict) and set(e) == {"ingrediente", "cantidad"}
            and isinstance(e["ingrediente"], str) and 1 <= len(e["ingrediente"].strip()) <= 80
            and type(e["cantidad"]) is int and 0 <= e["cantidad"] <= 50
            for e in extras
        )
        and len({normalizar(e["ingrediente"]) for e in extras}) == len(extras)
    )


def coincidencia_extra(opciones, referencia):
    """Opción de extra configurada que corresponde a la referencia; None si no hay una sola."""
    buscado = normalizar(str(referencia or ""))
    if not buscado:
        return None
    nombres = [(o, normalizar(o.get("nombre") or "")) for o in opciones]
    nombres = [(o, nombre) for o, nombre in nombres if nombre]
    exactas = [o for o, nombre in nombres if nombre == buscado]
    parciales = [o for o, nombre in nombres if buscado in nombre or nombre in buscado]
    claves = {_SINONIMOS_EXTRA[p] for p in buscado.split() if p in _SINONIMOS_EXTRA}
    sinonimos = [o for o, nombre in nombres if claves and any(c in nombre for c in claves)]
    for candidatas in (exactas, parciales, sinonimos):
        if len(candidatas) == 1:
            return candidatas[0]
    return None


def es_extra_carne(nombre):
    """Indica si el agregado es un medallón de carne."""
    return "medallon" in normalizar(str(nombre or "")) or "carne" in normalizar(str(nombre or ""))


def es_extra_cheddar(nombre):
    """Indica si el agregado es queso cheddar."""
    return "cheddar" in normalizar(str(nombre or ""))


def pregunta_producto_valida(texto):
    """Admite una pregunta breve; nunca HTML, enlaces ni instrucciones de comandos."""
    return (isinstance(texto, str) and 1 <= len(texto.strip()) <= 300
            and texto.strip().startswith("¿") and texto.strip().endswith("?")
            and texto.count("?") == texto.count("¿") == 1
            and not re.search(
                r"[a-z][a-z0-9+.-]*://|www\.|[<>\r\n$€£]|"
                r"cat[aá]logo\s+(?:N\b|\d+)|producto\s+(?:N\b|\d+)", texto, re.I,
            ))
