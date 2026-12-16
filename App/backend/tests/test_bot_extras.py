"""Extras desde el chat: la IA los expresa, el bot los resuelve y sugiere cheddar con carne."""

import json
from copy import deepcopy
from decimal import Decimal

from app.modules.whatsapp.application.edicion_conversacional import comando_guiado, resolver_items
from app.modules.whatsapp.application.edicion_multiple import editar_multiples
from app.modules.whatsapp.application.servicio_bot import ServicioBot
from app.modules.whatsapp.infrastructure import proveedores as p

CHEESE = {
    "id": 5, "nombre": "Cheese", "descripcion": "Medallón, cheddar y salsa Monu",
    "variantes": [{"nombre": "Simple"}, {"nombre": "Doble"}, {"nombre": "Triple"}],
    "extras_disponibles": [{"nombre": "Medallon de carne"}, {"nombre": "Queso cheddar"}],
}
OPCIONES = [
    {"ingrediente_id": 1, "nombre": "Medallon de carne", "precio": Decimal("2500"),
     "max_por_item": 2},
    {"ingrediente_id": 2, "nombre": "Queso cheddar", "precio": Decimal("700"),
     "max_por_item": 2},
]


class _Repo:
    def __init__(self, pedido):
        self._pedido = pedido

    async def pedido(self, _pedido_id):
        return deepcopy(self._pedido)


class _RepoPedidos:
    async def extras_producto(self, producto_id, _variante):
        return deepcopy(OPCIONES) if producto_id == CHEESE["id"] else []


class _Pedidos:
    def __init__(self):
        self.repo = _RepoPedidos()
        self.cotizados = []

    async def cotizar_edicion(self, _pedido_id, *, items, cambios):
        self.cotizados.append(deepcopy(items))
        return {
            "items": [{"nombre_producto": f"Cheese ({i['variante']})",
                       "cantidad": i["cantidad"], "extras": []} for i in items],
            "total": Decimal("20000"), "tipo_entrega": "RETIRO",
            "metodo_pago_acordado": "EFECTIVO",
        }


class _Productos:
    async def listar(self, solo_activos=True):
        return [deepcopy(CHEESE)]


class _Bot:
    _foto_operacion = staticmethod(ServicioBot._foto_operacion)
    _limpiar_solicitud = staticmethod(ServicioBot._limpiar_solicitud)
    quitables = set()

    def __init__(self, extras=None):
        item = {"id": 10, "producto_id": 5, "cantidad": 1, "variante": "Simple",
                "aclaraciones": None, "nombre_producto": "Cheese (Simple)"}
        if extras:
            item["extras"] = extras
        self.repo = _Repo({
            "id": 1, "version": 1, "estado": "PENDIENTE", "tipo_entrega": "RETIRO",
            "metodo_pago_acordado": "EFECTIVO", "total": Decimal("9000"),
            "pagado": Decimal("0"), "items": [item],
        })
        self.pedidos = _Pedidos()
        self.productos = _Productos()

    async def _derivar(self, *_args, **_kwargs):
        raise AssertionError("El cambio no debe derivarse al personal")


def _conversacion():
    return {"pedido_id": 1, "version": 3, "estado": "CREADO", "metodo_pago": "EFECTIVO",
            "contexto_chat": {}, "propuesta": None}


async def _resolver(bot, b, accion, texto="mensaje"):
    pedido = await bot.repo.pedido(1)
    return await resolver_items(bot, b, {"id": texto, "texto": texto}, pedido, accion)


async def test_cuadruple_en_plan_modifica_la_cheese_y_ofrece_cheddar():
    bot, b = _Bot(), _conversacion()
    plan = {"operaciones": [{"accion": "cambiar_variante",
                             "argumentos": {"item_indice": 1, "variante": "Cuádruple"}}]}
    respuesta = await editar_multiples(
        bot, b, {"id": "e1", "texto": "la quiero cuadruple"},
        {"accion": "editar_pedido", "argumentos": plan},
    )
    assert "cheddar extra" in respuesta and "$ 700" in respuesta
    assert b["contexto_chat"]["pregunta"] == "extra_cheddar"
    accion = comando_guiado("Sí", b)
    assert accion == {"accion": "completar_edicion", "argumentos": {
        "extras": [{"ingrediente": "Queso cheddar", "cantidad": 1}],
    }}
    respuesta = await editar_multiples(bot, b, {"id": "e2", "texto": "Sí"}, accion)
    assert "confirmar" in respuesta
    (items,) = bot.pedidos.cotizados
    assert len(items) == 1
    assert items[0]["producto_id"] == 5 and items[0]["variante"] == "Triple"
    assert items[0]["extras"] == [
        {"ingrediente_id": 1, "cantidad": 1}, {"ingrediente_id": 2, "cantidad": 1},
    ]
    assert b["propuesta"]["tipo"] == "MULTIPLE"


async def test_respuesta_no_conserva_triple_con_carne_sin_cheddar():
    bot, b = _Bot(), _conversacion()
    accion = {"accion": "cambiar_variante", "argumentos": {
        "item_indice": 1, "variante": "Triple",
        "extras": [{"ingrediente": "carne", "cantidad": 1}],
    }}
    assert "cheddar" in await _resolver(bot, b, accion)
    accion = comando_guiado("no, gracias", b)
    assert accion == {"accion": "completar_edicion", "argumentos": {}}
    items, nombre, _args = await _resolver(bot, b, accion, "no, gracias")
    assert nombre == "cambiar_variante" and len(items) == 1
    assert items[0]["variante"] == "Triple"
    assert items[0]["extras"] == [{"ingrediente_id": 1, "cantidad": 1}]


async def test_pregunta_pendiente_de_variante_se_completa_con_triple_y_carne():
    bot, b = _Bot(), _conversacion()
    accion = {"accion": "cambiar_variante", "argumentos": {"item_indice": 1, "variante": "Mega"}}
    assert "variante" in await _resolver(bot, b, accion)
    # Respuesta interpretada por la IA: «cheese triple con una carne extra».
    completar = {"accion": "completar_edicion", "argumentos": {
        "variante": "Triple", "extras": [{"ingrediente": "Medallon de carne", "cantidad": 1}],
    }}
    assert "cheddar" in await _resolver(bot, b, completar)
    completar = {"accion": "completar_edicion", "argumentos": {
        "extras": [{"ingrediente": "Queso cheddar", "cantidad": 2}],
    }}
    items, _nombre, _args = await _resolver(bot, b, completar)
    assert len(items) == 1 and items[0]["variante"] == "Triple"
    assert items[0]["extras"] == [
        {"ingrediente_id": 1, "cantidad": 1}, {"ingrediente_id": 2, "cantidad": 2},
    ]


async def test_extra_sobre_item_existente_conserva_los_vigentes_sin_volver_a_preguntar():
    bot, b = _Bot(extras=[{"ingrediente_id": 2, "cantidad": 1}]), _conversacion()
    accion = {"accion": "extras", "argumentos": {
        "item_indice": 1, "extras": [{"ingrediente": "medallón", "cantidad": 1}],
    }}
    items, nombre, _args = await _resolver(bot, b, accion)
    assert nombre == "extras"
    assert items[0]["variante"] == "Simple"
    assert items[0]["extras"] == [
        {"ingrediente_id": 1, "cantidad": 1}, {"ingrediente_id": 2, "cantidad": 1},
    ]


async def test_extra_no_habilitado_lista_opciones_y_conserva_el_cambio():
    bot, b = _Bot(), _conversacion()
    accion = {"accion": "cambiar_variante", "argumentos": {
        "item_indice": 1, "variante": "Doble",
        "extras": [{"ingrediente": "palta", "cantidad": 1}],
    }}
    respuesta = await _resolver(bot, b, accion)
    assert "Medallon de carne" in respuesta and "Queso cheddar" in respuesta
    assert b["contexto_chat"]["pregunta"] == "extra"
    items, _nombre, _args = await _resolver(bot, b, comando_guiado("no", b), "no")
    assert items[0]["variante"] == "Doble" and "extras" not in items[0]


def test_herramientas_de_ia_aceptan_extras_validos_y_rechazan_estructuras_libres():
    extras = [{"ingrediente": "Medallon de carne", "cantidad": 1}]
    assert p._argumentos_validos("extras", {"item_indice": 1, "extras": extras})
    assert p._argumentos_validos("cambiar_variante", {
        "item_indice": 1, "variante": "Triple", "extras": extras,
    })
    assert p._argumentos_validos("editar_pedido", {"operaciones": [
        {"accion": "extras", "argumentos": {"item_indice": 1, "extras": extras}},
    ]})
    assert not p._argumentos_validos("extras", {"extras": []})
    assert not p._argumentos_validos("extras", {"extras": [{"ingrediente": "x", "precio": 1}]})
    assert not p._argumentos_validos("extras", {"extras": extras * 2})
    assert not p._argumentos_validos("quitar_producto", {"item_indice": 1, "extras": extras})


def test_contexto_de_ia_incluye_extras_del_catalogo_y_sugerencia_pendiente():
    contexto = p._contexto_acotado({
        "catalogo": [{"id": 5, "nombre": "Cheese", "extras": ["Medallon de carne"]}],
        "items": [{"item_indice": 1, "nombre": "Cheese",
                   "extras": [{"nombre": "Queso cheddar", "cantidad": 1}]}],
        "edicion_pendiente": {
            "accion": "cambiar_variante", "sugerencia_extra": "Queso cheddar",
            "argumentos": {"variante": "Triple", "extras": [
                {"ingrediente": "Medallon de carne", "cantidad": 1}]},
        },
    })
    assert contexto["catalogo"][0]["extras"] == ["Medallon de carne"]
    assert contexto["items"][0]["extras"] == [{"nombre": "Queso cheddar", "cantidad": 1}]
    assert contexto["edicion_pendiente"]["sugerencia_extra"] == "Queso cheddar"
    assert contexto["edicion_pendiente"]["argumentos"]["extras"][0]["cantidad"] == 1


async def test_gemini_declara_herramienta_de_extras(monkeypatch):
    def responder(solicitud, timeout):
        datos = json.loads(solicitud.data)
        declaraciones = {f["name"]: f for f in datos["tools"][0]["functionDeclarations"]}
        assert "extras" in declaraciones
        assert "extras" in declaraciones["cambiar_variante"]["parameters"]["properties"]
        instrucciones = datos["systemInstruction"]["parts"][0]["text"]
        assert "cuádruple" in instrucciones and "sugerencia_extra" in instrucciones
        return {"candidates": [{"finishReason": "STOP", "content": {"parts": [{
            "functionCall": {"name": "cambiar_variante", "args": {
                "item_indice": 1, "variante": "Triple",
                "extras": [{"ingrediente": "Medallon de carne", "cantidad": 1}],
            }},
        }]}}]}

    monkeypatch.setattr(p, "_leer_json", responder)
    accion = await p.GeminiInterpretador("ficticia", "gemini-3.5-flash-lite").interpretar(
        "la quiero cuadruple", {},
    )
    assert accion["accion"] == "cambiar_variante"
    assert accion["argumentos"]["extras"][0]["ingrediente"] == "Medallon de carne"
