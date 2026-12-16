"""Aclaraciones y propuestas del chat; Pedidos es autoridad de la edición física."""

import re
from decimal import Decimal

from app.errores import ErrorDominio
from app.modules.pedidos.domain.entidades import EstadoPedido
from app.modules.whatsapp.domain.catalogo import (
    coincidencia_extra,
    coincidencias_productos,
    es_extra_carne,
    es_extra_cheddar,
    extras_validos,
    normalizar,
    pregunta_producto_valida,
)
from app.modules.whatsapp.domain.mensajes import resumen
from app.modules.whatsapp.domain.textos import dinero

ACCIONES_ITEMS = {
    "agregar_producto",
    "quitar_producto",
    "reemplazar_producto",
    "cambiar_variante",
    "personalizar",
    "cantidad",
    "quitar_ingrediente",
    "extras",
    "completar_edicion",
    "cancelar",
}
ARGUMENTOS_EDICION = {
    "agregar_producto": {"producto", "cantidad", "variante", "aclaraciones", "catalogo_indice",
                         "pregunta_producto", "extras"},
    "reemplazar_producto": {
        "producto", "cantidad", "variante", "aclaraciones", "catalogo_indice", "item_indice",
        "pregunta_producto", "extras",
    },
    "cambiar_variante": {
        "producto", "variante", "item_indice", "cantidad", "aclaraciones", "extras",
    },
    "quitar_producto": {"item_indice"},
    "cantidad": {"cantidad", "item_indice"},
    "personalizar": {"aclaraciones", "item_indice"},
    "quitar_ingrediente": {"ingrediente", "item_indice"},
    "extras": {"extras", "item_indice"},
    "cancelar": set(),
}
# Medallones que representa cada variante nombrada por el cliente.
MEDALLONES_VARIANTE = {"simple": 1, "doble": 2, "triple": 3, "cuadruple": 4, "quintuple": 5}
RESPUESTAS_SI = {"si", "dale", "ok", "bueno", "de una", "si dale", "si, dale", "si por favor",
                 "si, por favor", "obvio", "claro"}
RESPUESTAS_NO = {"no", "no gracias", "no, gracias", "asi esta bien", "asi nomas", "sin cheddar",
                 "sin extras", "sin extra", "ninguno"}
AYUDA = (
    "💬 Podés seguir sin IA con estos comandos:\n"
    "• *agregar*: muestra el catálogo, después elegí *catálogo N*.\n"
    "• *quitar producto N*, *cantidad N* o *reemplazar producto N*.\n"
    "• *variante Doble producto N* o *personalizar producto N* (opciones de la receta).\n"
    "• Datos: *retiro*, *delivery*, *efectivo*, *transferencia* o "
    "*direccion: Calle; numero: 123; localidad: Ensenada; referencias: timbre*.\n"
    "• *resumen*, *cancelar pedido* o *empleado*.\n"
    "Los cambios de importe requieren *confirmar*. No se cambia nada al mostrar opciones."
)


def comando_guiado(texto, b=None):
    """Gramática explícita: permite continuar sin presentar reglas locales como IA."""
    t = normalizar(texto)
    # Comandos fijos de consulta, confirmación, cancelación y alta.
    if t in {"ayuda", "menu", "opciones"}:
        return {"accion": "ayuda", "argumentos": {}}
    if t in {"resumen", "total", "estado"}:
        return {"accion": "consulta", "argumentos": {}}
    if t in {"confirmar", "confirmo", "confirmar pedido", "confirmo pedido"}:
        return {"accion": "confirmar", "argumentos": {}}
    if t in {"cancelar pedido", "cancelar mi pedido"}:
        return {"accion": "cancelar", "argumentos": {}}
    if t in {"agregar", "agregar producto"}:
        return {"accion": "agregar_producto", "argumentos": {}}
    # Comandos sobre un producto del pedido identificado por su posición.
    for patron, accion in (
        (r"quitar producto (\d+)", "quitar_producto"),
        (r"reemplazar producto (\d+)", "reemplazar_producto"),
        (r"personalizar producto (\d+)", "personalizar"),
    ):
        if m := re.fullmatch(patron, t):
            return {"accion": accion, "argumentos": {"item_indice": int(m[1])}}
    # Con una aclaración pendiente, cantidad y variante la completan en lugar de iniciar otra.
    pendiente = ((b or {}).get("contexto_chat") or {}).get("edicion")
    if m := re.fullmatch(r"cantidad (\d+)(?: producto (\d+))?", t):
        return {
            "accion": "completar_edicion" if pendiente else "cantidad",
            "argumentos": {"cantidad": int(m[1]), **({"item_indice": int(m[2])} if m[2] else {})},
        }
    if m := re.fullmatch(r"variante (.{1,60}?)(?: producto (\d+))?", t):
        return {
            "accion": "completar_edicion" if pendiente else "cambiar_variante",
            "argumentos": {
                "variante": m[1],
                **({"item_indice": int(m[2])} if m[2] else {}),
            },
        }
    # Respuestas cortas que solo tienen sentido para completar una edición pendiente.
    if pendiente:
        pregunta = ((b or {}).get("contexto_chat") or {}).get("pregunta")
        if pregunta in {"extra", "extra_cheddar"}:
            # «Sí» suma el extra sugerido; «no» sigue con los cambios ya pedidos.
            sugerido = pendiente.get("sugerencia_extra")
            if t in RESPUESTAS_SI and pregunta == "extra_cheddar" and sugerido:
                return {"accion": "completar_edicion", "argumentos": {
                    "extras": [{"ingrediente": sugerido, "cantidad": 1}],
                }}
            if t in RESPUESTAS_NO:
                return {"accion": "completar_edicion", "argumentos": {}}
        for patron, campo in (
            (r"catalogo (\d+)", "catalogo_indice"),
            (r"producto (\d+)", "item_indice"),
            (r"variante (.{1,60})", "variante"),
        ):
            if m := re.fullmatch(patron, t):
                valor = int(m[1]) if campo.endswith("indice") else m[1]
                return {"accion": "completar_edicion", "argumentos": {campo: valor}}
        if t in {"sin personalizaciones", "receta original"}:
            return {"accion": "completar_edicion", "argumentos": {"aclaraciones": ""}}
        if re.fullmatch(r"sin [\w ,áéíóúñ]+", t):
            return {"accion": "completar_edicion", "argumentos": {"aclaraciones": texto.strip()}}
    # «Sí» acepta la localidad del punto del mapa que el bot propuso para el borrador.
    direccion = (b or {}).get("direccion") or {}
    if (
        t in RESPUESTAS_SI and direccion.get("localidad_pendiente") and direccion.get("localidad")
        and ((b or {}).get("contexto_chat") or {}).get("pregunta") == "localidad"
    ):
        return {"accion": "datos", "argumentos": {"localidad": direccion["localidad"]}}
    # Datos de entrega y pago, sueltos o con el formato «campo: valor; campo: valor».
    if t in {"retiro", "delivery", "efectivo", "transferencia"}:
        campo = "tipo_entrega" if t in {"retiro", "delivery"} else "metodo_pago"
        return {"accion": "datos", "argumentos": {campo: t}}
    campos = {"direccion", "numero", "localidad", "referencias", "tipo_entrega", "metodo_pago"}
    segmentos = [s.partition(":") for s in texto.split(";")]
    if segmentos and all(
        sep and normalizar(clave) in campos and valor.strip() for clave, sep, valor in segmentos
    ):
        argumentos = {normalizar(k): v.strip() for k, _, v in segmentos}
        if len(argumentos) == len(segmentos):
            return {"accion": "datos", "argumentos": argumentos}
    return None


def es_modificacion(accion, b):
    """Indica si la acción solicitada modifica el pedido (productos, datos o confirmación de una
    propuesta).
    """
    nombre = accion.get("accion")
    return (
        nombre in ACCIONES_ITEMS | {"datos", "editar_pedido"}
        or (
            nombre == "preguntar"
            and (accion.get("argumentos") or {}).get("campo")
            in {"direccion", "numero", "localidad", "entrega", "pago", "producto", "variante"}
        )
        or (nombre == "confirmar" and bool(b.get("propuesta")))
    )


def requiere_personal(pedido):
    """Indica si el pedido ya avanzó a preparación o tiene repartidor, por lo que solo el personal
    puede modificarlo.
    """
    return pedido["estado"] not in {"PENDIENTE", "CONFIRMADO"} or bool(
        pedido.get("preparacion_en") or pedido.get("asignado")
    )


async def catalogo(bot):
    """Productos activos del catálogo, o lista vacía si el bot no tiene acceso al catálogo."""
    if bot.productos is None:
        return []
    return await bot.productos.listar(solo_activos=True)


def _guardar_pendiente(b, accion, argumentos, entrada, foto, campo):
    """Guarda una edición incompleta y la pregunta pendiente en el contexto del chat, invalidando
    cualquier propuesta anterior.
    """
    chat = dict(b.get("contexto_chat") or {})
    anterior = chat.get("edicion") or {}
    chat.update(
        pregunta=campo,
        edicion={
            "accion": accion,
            "argumentos": argumentos,
            "solicitud_id": anterior.get("solicitud_id", entrada["id"]),
            "operacion": foto,
        },
    )
    b["contexto_chat"] = chat
    b["propuesta"] = None
    b["version"] += 1


async def editar_productos(bot, b, entrada, accion):
    """Edita los productos del pedido desde el chat. Si la edición cambia el total, primero propone
    el nuevo importe y solo lo aplica cuando el cliente responde *confirmar*; los pedidos ya en
    preparación se derivan al personal.
    """
    pedido = await bot.repo.pedido(b["pedido_id"])
    if requiere_personal(pedido):
        return await bot._derivar(b, entrada, {"accion": "humano"})
    foto = bot._foto_operacion(pedido)
    nombre = accion.get("accion")
    propuesta = b.get("propuesta") or {}
    confirmar = nombre == "confirmar"
    # Confirmación de una propuesta previa: debe seguir vigente para la misma versión.
    if confirmar:
        if normalizar(entrada["texto"]) not in {
            "confirmar",
            "confirmo",
            "confirmar pedido",
            "confirmo pedido",
        }:
            return "💬 Para aceptar la propuesta respondé *confirmar*."
        if propuesta.get("version") != b["version"] or propuesta.get("operacion") != foto:
            bot._limpiar_solicitud(b)
            return (
                "💬 Tu pedido cambió. No apliqué la propuesta; "
                "revisá el resumen y pedí el cambio nuevamente."
            )
        # Cancelación confirmada: con pagos registrados la resuelve el personal.
        if propuesta.get("tipo") == "CANCELACION":
            if pedido["pagado"] > 0:
                return await bot._derivar(b, entrada, {"accion": "humano"})
            await bot.pedidos.cambiar_estado(
                pedido["id"],
                EstadoPedido.CANCELADO,
                usuario_id=None,
                version_esperada=pedido["version"],
                origen="WHATSAPP",
                motivo="Cancelación confirmada por el cliente",
            )
            bot._limpiar_solicitud(b)
            b["version"] += 1
            return "✅ Tu pedido fue cancelado. No se registraron cobros ni reintegros."
        nombre, args = propuesta["accion"]["accion"], dict(propuesta["accion"]["argumentos"])
        items = propuesta["items"]
    else:
        # Intención nueva: arma la composición de ítems o devuelve una aclaración.
        resultado = await resolver_items(bot, b, entrada, pedido, accion)
        if isinstance(resultado, str):
            return resultado
        items, nombre, args = resultado
    try:
        cotizacion = await bot.pedidos.cotizar_items(pedido["id"], items)
    except ErrorDominio as error:
        # Cotizar no escribe: errores de catálogo no dejan una transacción parcial.
        if "neto" in error.mensaje.lower() or "reintegro" in error.mensaje.lower():
            return await bot._derivar(b, entrada, {"accion": "humano"})
        return (
            f"💬 No pude proponer el cambio: {error.mensaje}. "
            "Tu pedido sigue sin cambios. Usá *ayuda* o *empleado*."
        )
    if confirmar and Decimal(propuesta["total"]) != cotizacion["total"]:
        bot._limpiar_solicitud(b)
        return (
            "💬 Cambiaron los precios o la disponibilidad. "
            "No apliqué el cambio; revisemos una nueva propuesta."
        )
    # Si la composición resultante es idéntica a la actual, no hay nada que guardar.
    campos = ("id", "producto_id", "cantidad", "variante", "aclaraciones", "extras")
    if [{k: i.get(k) for k in campos} for i in cotizacion["items"]] == [
        {k: i.get(k) for k in campos} for i in pedido["items"]
    ]:
        bot._limpiar_solicitud(b)
        b["version"] += 1
        detalle = (
            "sin ese ingrediente" if nombre == "quitar_ingrediente" else "con esas opciones"
        )
        return f"✅ Tu producto ya está guardado {detalle}.\n\n" + resumen(pedido)
    # Un cambio de importe no se aplica sin confirmación expresa del cliente.
    if not confirmar and cotizacion["total"] != pedido["total"]:
        b["propuesta"] = {
            "tipo": "COMPOSICION",
            "version": b["version"],
            "operacion": foto,
            "accion": {"accion": nombre, "argumentos": args},
            "items": items,
            "total": str(cotizacion["total"]),
        }
        b["contexto_chat"] = {"pregunta": None}
        return (
            "💰 Este sería el resumen y nuevo total:\n\n"
            + resumen({**pedido, **cotizacion})
            + "\n\nRespondé *confirmar* para aplicar el cambio."
        )
    # No capturar errores después de escribir: el worker revierte íntegramente el intento.
    await bot.pedidos.editar_items(
        pedido["id"],
        items=items,
        version_esperada=pedido["version"],
        usuario_id=None,
        origen="WHATSAPP",
        total_esperado=cotizacion["total"],
    )
    # Si el nuevo total supera lo ya transferido, el pago vuelve a quedar pendiente.
    if b["metodo_pago"] == "TRANSFERENCIA" and cotizacion["total"] > pedido["pagado"]:
        b["estado_pago"] = "PENDIENTE"
    b["version"] += 1
    bot._limpiar_solicitud(b)
    await bot.repo.historial(
        b,
        {"accion": nombre, "argumentos": args},
        {"pedido_version": pedido["version"], "total": str(pedido["total"])},
        {"total": str(cotizacion["total"])},
        "APLICADO",
    )
    return "✅ Cambio guardado.\n\n" + resumen(await bot.repo.pedido(pedido["id"]))


def extras_entrada(extras):
    """Retira los importes congelados antes de enviar una composición a Pedidos."""
    return [{"ingrediente_id": e["ingrediente_id"], "cantidad": e["cantidad"]} for e in extras]


def _combinar_extras(anteriores, nuevos):
    """Une extras pedidos por nombre: el pedido más reciente reemplaza la cantidad anterior."""
    combinados = {normalizar(e["ingrediente"]): e for e in anteriores or []}
    combinados.update({normalizar(e["ingrediente"]): e for e in nuevos or []})
    return list(combinados.values())


async def _variante_ampliada(bot, producto, variantes, pedida):
    """Para una variante mayor que la carta (p. ej. «cuádruple» con Triple como máximo) devuelve
    la variante mayor y los medallones extra que faltan, solo si el local ofrece ese extra.
    """
    medallones = MEDALLONES_VARIANTE.get(normalizar(str(pedida or "")))
    conocidas = {
        MEDALLONES_VARIANTE[normalizar(v["nombre"])]: v["nombre"]
        for v in variantes if normalizar(v["nombre"]) in MEDALLONES_VARIANTE
    }
    if not medallones or not conocidas or medallones <= max(conocidas):
        return None
    mayor = conocidas[max(conocidas)]
    opciones = await bot.pedidos.repo.extras_producto(producto["id"], mayor)
    medallon = next((o for o in opciones if es_extra_carne(o["nombre"])), None)
    if medallon is None:
        return None
    return mayor, {"ingrediente": medallon["nombre"], "cantidad": medallones - max(conocidas)}


async def _extras_resueltos(
    bot, b, entrada, foto, nombre, args, *, producto, variante, actuales, sugerencia_resuelta,
):
    """Traduce los extras pedidos a la configuración del local y los combina con los vigentes.

    Devuelve los extras del ítem o el texto de una aclaración: un extra no habilitado, o la
    sugerencia de cheddar cuando se suma carne y el producto lo ofrece como extra.
    """
    opciones = await bot.pedidos.repo.extras_producto(producto["id"], variante)
    resultado = {e["ingrediente_id"]: e["cantidad"] for e in actuales}
    agregados = []
    for solicitado in args["extras"]:
        opcion = coincidencia_extra(opciones, solicitado["ingrediente"])
        if opcion is None:
            # Se conserva el resto del cambio y se pregunta qué extra quiere.
            sin_extras = {k: v for k, v in args.items() if k != "extras"}
            _guardar_pendiente(b, nombre, sin_extras, entrada, foto, "extra")
            b["contexto_chat"]["edicion"]["producto_elegido_id"] = producto["id"]
            if not opciones:
                return (
                    f"🍔 {producto['nombre']} no tiene extras habilitados. "
                    "¿Seguimos con el cambio sin extras? Respondé *no* para continuar sin ellos."
                )
            return (
                f"🍔 {producto['nombre']} no ofrece {solicitado['ingrediente']} como extra. "
                "Podés sumar: " + ", ".join(o["nombre"] for o in opciones)
                + ". ¿Cuál querés? Si preferís seguir sin extras, respondé *no*."
            )
        resultado[opcion["ingrediente_id"]] = solicitado["cantidad"]
        if solicitado["cantidad"]:
            agregados.append(opcion)
    cheddar = next((o for o in opciones if es_extra_cheddar(o["nombre"])), None)
    if (
        not sugerencia_resuelta and cheddar is not None
        and any(es_extra_carne(o["nombre"]) for o in agregados)
        and not resultado.get(cheddar["ingrediente_id"])
    ):
        _guardar_pendiente(b, nombre, args, entrada, foto, "extra_cheddar")
        b["contexto_chat"]["edicion"].update(
            producto_elegido_id=producto["id"], sugerencia_extra=cheddar["nombre"],
        )
        return (
            f"🧀 ¿Le sumamos también cheddar extra a tu {producto['nombre']}? "
            f"Son {dinero(cheddar['precio'])} más por hamburguesa. Respondé *sí* o *no*."
        )
    return [
        {"ingrediente_id": i, "cantidad": c} for i, c in sorted(resultado.items()) if c
    ]


async def resolver_items(bot, b, entrada, pedido, accion, *, permitir_vacio=False):
    """Prepara una composicion sin escribir el pedido; conserva aclaraciones en b."""
    nombre = accion.get("accion")
    foto = bot._foto_operacion(pedido)
    args = dict(accion.get("argumentos") or {})
    # Una intención nueva invalida la confirmación anterior incluso si falla.
    b["propuesta"] = None
    pendiente = (b.get("contexto_chat") or {}).get("edicion") or {}
    # Completar una edición pendiente retoma la acción y los argumentos guardados.
    if nombre == "completar_edicion":
        if not pendiente:
            return AYUDA
        if pendiente["operacion"] != foto:
            bot._limpiar_solicitud(b)
            return "💬 Tu pedido cambió. Revisá el resumen antes de pedir nuevamente el cambio."
        nombre = pendiente["accion"]
        respuesta = args
        args = {**pendiente["argumentos"], **respuesta}
        anteriores = pendiente["argumentos"].get("extras")
        if anteriores and respuesta.get("extras"):
            args["extras"] = _combinar_extras(anteriores, respuesta["extras"])
    elif pendiente:
        # Una intención nueva reemplaza explícitamente la aclaración anterior.
        b["contexto_chat"].pop("edicion", None)
    # Argumentos fuera de lo permitido o preguntas inválidas de la IA se derivan al personal.
    permitidos = ARGUMENTOS_EDICION.get(nombre, set())
    if set(args) - permitidos:
        return await bot._derivar(b, entrada, {"accion": "humano"})
    if "extras" in args and not extras_validos(args["extras"]):
        return "💬 No pude interpretar los extras. Tu pedido sigue sin cambios; reformulalos."
    # La sugerencia de cheddar se hace una sola vez por solicitud.
    sugerencia_resuelta = (
        accion.get("accion") == "completar_edicion" and bool(pendiente.get("sugerencia_extra"))
    )
    pregunta_ia = args.pop("pregunta_producto", None)
    if pregunta_ia is not None and not pregunta_producto_valida(pregunta_ia):
        return await bot._derivar(b, entrada, {"accion": "humano"})
    # Copia editable de los ítems actuales del pedido.
    items = [
        {**{
            k: i[k]
            for k in ("id", "producto_id", "cantidad", "aclaraciones", "variante")
            if k in i
        }, **({"extras": extras_entrada(i["extras"])} if i.get("extras") else {})}
        for i in pedido["items"]
    ]
    if nombre == "cancelar":
        return await _cancelar(bot, b, entrada, pedido, foto)
    # La IA pidió una aclaración sobre el producto: se guarda y se reenvía al cliente.
    if pregunta_ia:
        _guardar_pendiente(b, nombre, args, entrada, foto, "producto")
        b["contexto_chat"]["edicion"]["pregunta_producto"] = pregunta_ia.strip()
        return pregunta_ia.strip()
    # Las acciones sobre un producto existente requieren saber cuál; con uno solo se asume.
    indice = args.get("item_indice")
    if nombre != "agregar_producto":
        if indice is None and len(items) == 1:
            indice = 1
            args["item_indice"] = 1
        if type(indice) is not int or not 1 <= indice <= len(items):
            _guardar_pendiente(b, nombre, args, entrada, foto, "producto")
            listado = "\n".join(
                f"{n}. {i['nombre_producto']}" for n, i in enumerate(pedido["items"], 1)
            )
            return f"🍔 ¿Cuál producto querés modificar?\n{listado}\nRespondé *producto N*."
    if nombre == "quitar_producto":
        if len(items) == 1 and not permitir_vacio:
            return await _cancelar(bot, b, entrada, pedido, foto)
        items.pop(indice - 1)
    elif nombre in {"agregar_producto", "reemplazar_producto", "cambiar_variante"}:
        # Altas, reemplazos y cambios de variante necesitan resolver el producto del catálogo.
        productos = await catalogo(bot)
        if not productos:
            return await bot._derivar(b, entrada, {"accion": "humano"})
        producto = None
        elegido_pendiente = (
            pendiente.get("producto_elegido_id")
            if accion.get("accion") == "completar_edicion"
            and args.get("producto") == pendiente.get("argumentos", {}).get("producto")
            else None
        )
        if nombre == "cambiar_variante":
            producto = next(
                (p for p in productos if p["id"] == items[indice - 1]["producto_id"]), None
            )
            if args.get("producto") and (
                not producto or normalizar(args["producto"]) != normalizar(producto["nombre"])
            ):
                return await bot._derivar(b, entrada, {"accion": "humano"})
        elif "catalogo_indice" in args:
            opciones = (b.get("contexto_chat") or {}).get("catalogo_opciones", [])
            elegido = args["catalogo_indice"]
            if type(elegido) is int and 1 <= elegido <= len(opciones):
                producto = next(
                    (p for p in productos if p["id"] == opciones[elegido - 1]), None
                )
        elif elegido_pendiente is not None:
            producto = next((p for p in productos if p["id"] == elegido_pendiente), None)
        elif args.get("producto"):
            coincidencias = coincidencias_productos(productos, args["producto"])
            if len(coincidencias) == 1:
                producto = coincidencias[0]
            elif coincidencias:
                productos = coincidencias
        # Producto sin resolver: se ofrece el listado del catálogo para elegir.
        if producto is None:
            args.pop("catalogo_indice", None)
            _guardar_pendiente(b, nombre, args, entrada, foto, "producto")
            b["contexto_chat"]["catalogo_opciones"] = [p["id"] for p in productos[:30]]
            listado = "\n".join(f"{n}. {p['nombre']}" for n, p in enumerate(productos[:30], 1))
            return f"🍔 Elegí un producto del catálogo:\n{listado}\nRespondé *catálogo N*."
        args.pop("catalogo_indice", None)
        args["producto"] = producto["nombre"]
        # La variante debe ser una de las ofrecidas por el producto.
        variantes = producto.get("variantes") or []
        seleccion = next(
            (
                v["nombre"]
                for v in variantes
                if normalizar(v["nombre"]) == normalizar(str(args.get("variante", "")))
            ),
            None,
        )
        if variantes and seleccion is None:
            # «Cuádruple» sobre una carta que llega a Triple: variante mayor y medallón extra.
            ampliada = await _variante_ampliada(bot, producto, variantes, args.get("variante"))
            if ampliada:
                seleccion, medallon = ampliada
                args["variante"] = seleccion
                args["extras"] = _combinar_extras(args.get("extras") or [], [medallon])
        if variantes and seleccion is None:
            _guardar_pendiente(b, nombre, args, entrada, foto, "variante")
            b["contexto_chat"]["edicion"]["producto_elegido_id"] = producto["id"]
            return (
                f"🍔 ¿Qué variante querés para {producto['nombre']}? "
                + ", ".join(v["nombre"] for v in variantes)
                + ". Respondé *variante NOMBRE*."
            )
        # Los reemplazos conservan la cantidad anterior si el cliente no indicó otra.
        cantidad = args.get("cantidad")
        if nombre in {"reemplazar_producto", "cambiar_variante"} and cantidad is None:
            cantidad = items[indice - 1]["cantidad"]
        if type(cantidad) is not int or not 1 <= cantidad <= 50:
            _guardar_pendiente(b, nombre, args, entrada, foto, "cantidad")
            b["contexto_chat"]["edicion"]["producto_elegido_id"] = producto["id"]
            return "🍔 ¿Cuántas unidades querés agregar? Respondé *cantidad N* (1 a 50)."
        nuevo = {
            "producto_id": producto["id"],
            "cantidad": cantidad,
            "variante": seleccion,
            "aclaraciones": args.get("aclaraciones") or None,
        }
        extras = None
        if args.get("extras"):
            # Un cambio de variante conserva los extras vigentes y suma los pedidos.
            extras = await _extras_resueltos(
                bot, b, entrada, foto, nombre, args,
                producto={"id": producto["id"], "nombre": producto["nombre"]},
                variante=seleccion,
                actuales=(items[indice - 1].get("extras") or []
                          if nombre == "cambiar_variante" else []),
                sugerencia_resuelta=sugerencia_resuelta,
            )
            if isinstance(extras, str):
                return extras
        if nombre == "agregar_producto":
            if extras:
                nuevo["extras"] = extras
            items.append(nuevo)
        elif nombre == "cambiar_variante" and seleccion == items[indice - 1].get("variante"):
            # Repetir la variante vigente no representa una nueva compra ni
            # autoriza actualizar el precio o la receta ya acordados.
            items[indice - 1]["cantidad"] = cantidad
            if "aclaraciones" in args:
                items[indice - 1]["aclaraciones"] = args["aclaraciones"] or None
            if extras is not None:
                items[indice - 1]["extras"] = extras
        else:
            if nombre == "cambiar_variante" and "aclaraciones" not in args:
                nuevo["aclaraciones"] = items[indice - 1].get("aclaraciones")
            if nombre == "cambiar_variante" and items[indice - 1].get("extras"):
                # La nueva línea se revalida contra la receta de la variante elegida.
                nuevo["extras"] = items[indice - 1]["extras"]
            if extras is not None:
                nuevo["extras"] = extras
            items[indice - 1] = nuevo
    elif nombre == "extras":
        item = items[indice - 1]
        nombre_producto = pedido["items"][indice - 1].get("nombre_producto", "tu producto")
        if not args.get("extras"):
            if accion.get("accion") == "completar_edicion":
                # Respondió que no quiere extras: la composición queda igual.
                return items, nombre, args
            opciones = await bot.pedidos.repo.extras_producto(
                item["producto_id"], item.get("variante")
            )
            if not opciones:
                return f"🍔 {nombre_producto} no tiene extras habilitados por ahora."
            _guardar_pendiente(b, nombre, args, entrada, foto, "extra")
            return (
                f"🍔 ¿Qué extra querés sumar a {nombre_producto}? Podés elegir: "
                + ", ".join(o["nombre"] for o in opciones) + "."
            )
        extras = await _extras_resueltos(
            bot, b, entrada, foto, nombre, args,
            producto={"id": item["producto_id"], "nombre": nombre_producto},
            variante=item.get("variante"), actuales=item.get("extras") or [],
            sugerencia_resuelta=sugerencia_resuelta,
        )
        if isinstance(extras, str):
            return extras
        item["extras"] = extras
    elif nombre == "cantidad":
        cantidad = args.get("cantidad")
        if type(cantidad) is not int or not 1 <= cantidad <= 50:
            _guardar_pendiente(b, nombre, args, entrada, foto, "cantidad")
            return (
                "🍔 Respondé *cantidad N*, entre 1 y 50; para quitar usá *quitar producto N*."
            )
        items[indice - 1]["cantidad"] = cantidad
    elif nombre in {"personalizar", "quitar_ingrediente"}:
        # Quitar un ingrediente se registra como aclaración «Sin X» del ítem.
        if nombre == "quitar_ingrediente":
            ingrediente = str(args.get("ingrediente", ""))
            notas = items[indice - 1].get("aclaraciones") or ""
            args["aclaraciones"] = ", ".join(filter(None, [notas, "Sin " + ingrediente]))
        if "aclaraciones" not in args:
            _guardar_pendiente(b, nombre, args, entrada, foto, "personalizacion")
            ingredientes = await bot._ingredientes_item(pedido["items"][indice - 1])
            opciones = [
                i["nombre"] for i in ingredientes if i["nombre"].casefold() in bot.quitables
            ]
            return (
                "🍔 Podés indicar *Sin ingrediente* ("
                + ", ".join(opciones)
                + ") o *receta original* para retirar las personalizaciones."
            )
        items[indice - 1]["aclaraciones"] = args["aclaraciones"] or None
    else:
        return AYUDA
    return items, nombre, args


async def _cancelar(bot, b, entrada, pedido, foto):
    """Propone cancelar el pedido pidiendo confirmación; con pagos registrados se deriva al
    personal.
    """
    if pedido["pagado"] > 0:
        return await bot._derivar(b, entrada, {"accion": "humano"})
    b["propuesta"] = {"tipo": "CANCELACION", "version": b["version"], "operacion": foto}
    return (
        "💬 Cancelar el pedido también resuelve quitar su último producto. "
        "Respondé *confirmar* para cancelar; tu pedido sigue vigente hasta entonces."
    )
