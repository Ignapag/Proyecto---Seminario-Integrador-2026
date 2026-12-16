"""«Completar en el chat»: la localidad del mapa se pregunta antes de crear el pedido."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.modules.whatsapp.application.edicion_conversacional import comando_guiado
from app.modules.whatsapp.application.servicio_bot import ServicioBot
from app.modules.whatsapp.presentation.esquemas import BorradorEntrada

ZONAS = ["Ensenada", "El Dique", "Punta Lara"]


class _RepoPedidos:
    async def productos(self, ids):
        return [{"id": i, "disponible": True, "variantes": []} for i in ids]


class _Pedidos:
    def __init__(self):
        self.repo = _RepoPedidos()
        self.creados = []

    async def crear(self, **datos):
        self.creados.append(datos)
        return {"id": 99, "items": [{"cantidad": 1, "nombre_producto": "Cheese"}],
                "total": Decimal("10500"), "tipo_entrega": datos["tipo_entrega"]}

    async def validar_disponibilidad_items(self, _items):
        return None

    async def validar_ubicacion_delivery(self, _lat, _lng, _punto):
        return {"cubierta": True, "zona": {"nombre": "Ensenada"}, "punto_encuentro": None}


class _RepoBot:
    def __init__(self):
        self.borradores = []

    async def localidades(self):
        return list(ZONAS)

    async def crear_borrador(self, _hash, _cliente_id, datos):
        self.borradores.append(datos)
        return {"expira_en": datetime.now(UTC) + timedelta(hours=1)}


def _servicio():
    return ServicioBot(_RepoBot(), _Pedidos(), transferencia="Alias monu.burger")


def _borrador():
    return {
        "pedido_id": None, "version": 1, "estado": "VINCULADO", "cliente_id": 7,
        "tipo_entrega": "DELIVERY", "metodo_pago": "TRANSFERENCIA", "contexto_chat": {},
        "propuesta": None, "items": [{"producto_id": 1, "cantidad": 1}],
        "direccion": {"calle": "Calle 52", "numero": "123", "localidad": "Ensenada",
                      "lat": -34.86, "lng": -57.91, "localidad_pendiente": True},
    }


async def _responder(s, b, texto, accion):
    entrada = {"id": texto, "texto": texto}
    respuesta = await s._recoger_datos(b, accion, entrada)
    return respuesta if respuesta is not None else await s._completar(b, accion, texto)


async def test_localidad_para_el_chat_se_pregunta_antes_del_comprobante():
    s, b = _servicio(), _borrador()
    respuesta = await s._completar(b, {"accion": "consulta", "argumentos": {}})
    assert "localidad" in respuesta and "Ensenada, El Dique o Punta Lara" in respuesta
    assert "comprobante" not in respuesta.lower()
    assert b["contexto_chat"]["pregunta"] == "localidad"
    assert s.pedidos.creados == []


async def test_si_conserva_la_localidad_y_el_punto_del_mapa():
    s, b = _servicio(), _borrador()
    await s._completar(b, {"accion": "consulta", "argumentos": {}})
    accion = comando_guiado("Sí", b)
    assert accion == {"accion": "datos", "argumentos": {"localidad": "Ensenada"}}
    respuesta = await _responder(s, b, "Sí", accion)
    assert "Recibimos tu pedido" in respuesta and "comprobante" in respuesta
    (creado,) = s.pedidos.creados
    assert creado["direccion_nueva"]["localidad"] == "Ensenada"
    assert creado["direccion_nueva"]["lat"] == -34.86


async def test_otra_localidad_reemplaza_la_sugerida_y_descarta_el_punto():
    s, b = _servicio(), _borrador()
    await s._completar(b, {"accion": "consulta", "argumentos": {}})
    respuesta = await _responder(
        s, b, "punta lara", {"accion": "datos", "argumentos": {"localidad": "punta lara"}},
    )
    assert "Recibimos tu pedido" in respuesta
    (creado,) = s.pedidos.creados
    direccion = creado["direccion_nueva"]
    assert direccion["localidad"] == "Punta Lara" and direccion["calle"] == "Calle 52"
    assert direccion["lat"] is None and direccion["lng"] is None


async def test_localidad_sin_cobertura_vuelve_a_preguntar_sin_crear_pedido():
    s, b = _servicio(), _borrador()
    await s._completar(b, {"accion": "consulta", "argumentos": {}})
    respuesta = await _responder(
        s, b, "La Plata", {"accion": "datos", "argumentos": {"localidad": "La Plata"}},
    )
    assert "no llegamos a La Plata" in respuesta and "localidad" in respuesta
    assert s.pedidos.creados == []
    assert "localidad" not in b["contexto_chat"].get("datos", {})


async def test_borrador_web_marca_la_localidad_pendiente_solo_si_quedo_para_el_chat():
    datos = BorradorEntrada.model_validate({
        "tipo_entrega": "DELIVERY", "metodo_pago": "TRANSFERENCIA", "localidad_en_chat": True,
        "direccion_nueva": {"calle": "Calle 52", "numero": "123", "localidad": "Ensenada",
                            "lat": -34.86, "lng": -57.91},
        "items": [{"producto_id": 1, "cantidad": 1}],
    }).model_dump()
    s = _servicio()
    await s.crear_borrador(None, datos)
    await s.crear_borrador(None, {**datos, "localidad_en_chat": False})
    marcado, elegido = s.repo.borradores
    assert marcado["direccion_nueva"]["localidad_pendiente"] is True
    assert "localidad_pendiente" not in elegido["direccion_nueva"]


def _borrador_sin_direccion():
    return {**_borrador(), "direccion": None}


async def test_direccion_escrita_en_el_chat_acepta_el_dique():
    s, b = _servicio(), _borrador_sin_direccion()
    assert "El Dique" in await s._completar(b, {"accion": "consulta", "argumentos": {}})
    respuesta = await _responder(s, b, "calle 3 456", {"accion": "datos", "argumentos": {
        "direccion": "Calle 3", "numero": "456",
    }})
    assert respuesta == "📍 ¿En qué localidad es la entrega: Ensenada, El Dique o Punta Lara?"
    respuesta = await _responder(
        s, b, "el dique", {"accion": "datos", "argumentos": {"localidad": "el dique"}},
    )
    assert "Recibimos tu pedido" in respuesta
    (creado,) = s.pedidos.creados
    assert creado["direccion_nueva"]["localidad"] == "El Dique"


async def test_direccion_escrita_fuera_de_reparto_lista_las_zonas_activas():
    s, b = _servicio(), _borrador_sin_direccion()
    respuesta = await _responder(s, b, "calle 7 1 la plata", {"accion": "datos", "argumentos": {
        "direccion": "Calle 7", "numero": "1", "localidad": "La Plata",
    }})
    assert respuesta == (
        "📍 Por ahora llegamos a Ensenada, El Dique y Punta Lara. ¿En cuál es la entrega?"
    )
    assert s.pedidos.creados == []
