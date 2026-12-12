"""Entidades y algoritmos del dominio de delivery.

Todo lo de este archivo es logica pura: no toca la base ni FastAPI, y por eso
se puede probar sin infraestructura.

Cubre las tareas 9 y 10 del cronograma:
  - agrupar_pedidos()   : agrupacion geografica (RF-04)
  - elegir_repartidor() : asignacion al disponible mas cercano (RF-04)
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime
from enum import StrEnum
from math import asin, cos, radians, sin, sqrt

#: Radio de la Tierra en kilometros.
RADIO_TIERRA_KM = 6371.0


class EstadoViaje(StrEnum):
    """Ciclo de vida de un viaje de reparto: planificado, en ruta, finalizado o cancelado."""

    PLANIFICADO = "PLANIFICADO"
    EN_RUTA = "EN_RUTA"
    FINALIZADO = "FINALIZADO"
    CANCELADO = "CANCELADO"


class EstadoEnvio(StrEnum):
    """Estado de cada envío (pedido) dentro de un viaje, desde pendiente hasta entregado/fallido."""

    PENDIENTE = "PENDIENTE"
    ASIGNADO = "ASIGNADO"
    EN_CAMINO = "EN_CAMINO"
    ENTREGADO = "ENTREGADO"
    FALLIDO = "FALLIDO"


class EstadoRepartidor(StrEnum):
    """Disponibilidad operativa del repartidor para recibir nuevos viajes."""

    DISPONIBLE = "DISPONIBLE"
    EN_RUTA = "EN_RUTA"
    FUERA_DE_SERVICIO = "FUERA_DE_SERVICIO"


def distancia_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Distancia en linea recta entre dos coordenadas (haversine).

    Replica la funcion distancia_km() de la base para poder calcular sin
    ida y vuelta a PostgreSQL. Las pruebas verifican que ambas coincidan.
    """
    # Fórmula de haversine sobre la esfera terrestre; el resultado se redondea a metros.
    lat1_r, lat2_r = radians(lat1), radians(lat2)
    dif_lat = radians(lat2 - lat1)
    dif_lng = radians(lng2 - lng1)

    a = sin(dif_lat / 2) ** 2 + cos(lat1_r) * cos(lat2_r) * sin(dif_lng / 2) ** 2
    return round(RADIO_TIERRA_KM * 2 * asin(sqrt(a)), 3)


@dataclass(slots=True, frozen=True)
class PedidoParaDespachar:
    """Pedido listo, esperando que se le asigne un repartidor."""

    pedido_id: int
    numero: int
    zona_id: int | None
    zona_nombre: str | None
    lat: float | None
    lng: float | None
    creado_en: datetime

    @property
    def tiene_ubicacion(self) -> bool:
        """Indica si el pedido tiene coordenadas de entrega conocidas."""
        return self.lat is not None and self.lng is not None

    def distancia_a(self, otro: PedidoParaDespachar) -> float | None:
        """Distancia en km a otro pedido, o ``None`` si alguno no tiene ubicación."""
        if not (self.tiene_ubicacion and otro.tiene_ubicacion):
            return None
        return distancia_km(self.lat, self.lng, otro.lat, otro.lng)  # type: ignore[arg-type]


@dataclass(slots=True, frozen=True)
class RepartidorDisponible:
    """Repartidor activo candidato, su carga y los pedidos de su próxima salida."""

    repartidor_id: int
    nombre: str
    lat: float | None
    lng: float | None
    hamburguesas_asignadas: int = 0
    estado: str = "DISPONIBLE"
    pedidos_asignados: int = 0
    pedidos_en_salida: tuple[PedidoParaDespachar, ...] = ()

    @property
    def tiene_ubicacion(self) -> bool:
        """Indica si se conoce la última posición del repartidor."""
        return self.lat is not None and self.lng is not None


@dataclass(slots=True)
class GrupoDeReparto:
    """Conjunto de pedidos que sale en un mismo viaje."""

    pedidos: list[PedidoParaDespachar] = field(default_factory=list)

    @property
    def cantidad(self) -> int:
        """Cantidad de pedidos que lleva el grupo."""
        return len(self.pedidos)

    @property
    def zona_id(self) -> int | None:
        """Zona de cobertura del grupo (la del primer pedido)."""
        return self.pedidos[0].zona_id if self.pedidos else None

    @property
    def punto_de_referencia(self) -> tuple[float, float] | None:
        """Ubicacion del primer pedido: es el punto al que se despacha primero."""
        for pedido in self.pedidos:
            if pedido.tiene_ubicacion:
                return (pedido.lat, pedido.lng)  # type: ignore[return-value]
        return None

    def distancia_desde(self, repartidor: RepartidorDisponible) -> float | None:
        """Distancia del repartidor al primer domicilio con ubicación del grupo."""
        referencia = self.punto_de_referencia
        if referencia is None or not repartidor.tiene_ubicacion:
            return None
        return distancia_km(repartidor.lat, repartidor.lng, *referencia)  # type: ignore[arg-type]

    def puede_agruparse_con(self, otro: PedidoParaDespachar, radio_km: float) -> bool:
        """Indica si el destino puede sumarse a esta salida planificada."""
        if self.cantidad != 1 or not _misma_zona(self.pedidos[0], otro):
            return False
        distancia = self.pedidos[0].distancia_a(otro)
        return distancia is not None and distancia <= radio_km


# ---------------------------------------------------------------------
# Tarea 9: agrupacion geografica
# ---------------------------------------------------------------------

def agrupar_pedidos(
    pedidos: list[PedidoParaDespachar],
    *,
    radio_km: float,
    max_por_viaje: int = 2,
) -> list[GrupoDeReparto]:
    """Agrupa pedidos cercanos para que salgan en el mismo viaje.

    Regla acordada con el cliente: dos pedidos viajan juntos si estan en la
    **misma zona de cobertura** y a menos de `radio_km` entre si.

    El recorrido arranca siempre por el pedido mas antiguo. Esa prioridad
    evita que un pedido quede postergado indefinidamente porque el algoritmo
    encuentra mejores pares entre los mas nuevos.

    Un pedido sin ningun vecino cercano sale solo: agrupar es una
    optimizacion, no una condicion para despachar.
    """
    if max_por_viaje < 1:
        raise ValueError("max_por_viaje debe ser al menos 1")

    # Orden por antigüedad (y id como desempate) para priorizar a los más viejos.
    pendientes = sorted(pedidos, key=lambda p: (p.creado_en, p.pedido_id))
    grupos: list[GrupoDeReparto] = []

    # Cada vuelta toma el pedido más antiguo como ancla y le suma vecinos cercanos.
    while pendientes:
        ancla = pendientes.pop(0)
        grupo = GrupoDeReparto(pedidos=[ancla])

        # Completa el viaje con el vecino más cercano hasta llegar al máximo permitido.
        while grupo.cantidad < max_por_viaje:
            companiero = _vecino_mas_cercano(ancla, pendientes, radio_km)
            if companiero is None:
                break
            pendientes.remove(companiero)
            grupo.pedidos.append(companiero)

        grupos.append(grupo)

    return grupos


def _vecino_mas_cercano(
    ancla: PedidoParaDespachar,
    candidatos: list[PedidoParaDespachar],
    radio_km: float,
) -> PedidoParaDespachar | None:
    """Pedido mas cercano al ancla que cumple zona y radio."""
    mejor: PedidoParaDespachar | None = None
    mejor_distancia = float("inf")

    # Se queda con el candidato de la misma zona más cercano que esté dentro del radio.
    for candidato in candidatos:
        if not _misma_zona(ancla, candidato):
            continue
        distancia = ancla.distancia_a(candidato)
        if distancia is None or distancia > radio_km:
            continue
        if distancia < mejor_distancia:
            mejor, mejor_distancia = candidato, distancia

    return mejor


def _misma_zona(uno: PedidoParaDespachar, otro: PedidoParaDespachar) -> bool:
    """Dos pedidos sin zona resuelta nunca se agrupan: no hay como saber si
    estan cerca de verdad."""
    if uno.zona_id is None or otro.zona_id is None:
        return False
    return uno.zona_id == otro.zona_id


# ---------------------------------------------------------------------
# Tarea 10: asignacion automatica
# ---------------------------------------------------------------------

def elegir_repartidor(
    grupo: GrupoDeReparto,
    repartidores: list[RepartidorDisponible],
    *,
    radio_busqueda_km: float | None = None,
    radio_agrupacion_km: float = 1.5,
    max_por_viaje: int = 2,
) -> RepartidorDisponible | None:
    """Elige por cercanía y luego por carga, respetando la capacidad de su salida."""
    if not repartidores:
        return None
    if grupo.punto_de_referencia is None:
        return None

    pedido_nuevo = grupo.pedidos[0] if grupo.cantidad == 1 else None
    candidatos: list[tuple[float | None, int, int, RepartidorDisponible]] = []
    for repartidor in repartidores:
        salida_actual = list(repartidor.pedidos_en_salida)
        if salida_actual and (
            len(salida_actual) + grupo.cantidad > max_por_viaje
            or grupo.cantidad != 1
            or pedido_nuevo is None
            or not GrupoDeReparto(pedidos=salida_actual).puede_agruparse_con(
                pedido_nuevo, radio_agrupacion_km
            )
        ):
            continue
        distancia = grupo.distancia_desde(repartidor)
        if (
            radio_busqueda_km is not None
            and distancia is not None
            and distancia > radio_busqueda_km
        ):
            continue
        candidatos.append(
            (
                distancia,
                repartidor.pedidos_asignados,
                repartidor.repartidor_id,
                repartidor,
            )
        )

    if not candidatos:
        return None

    # Una posición desconocida queda detrás de las comparables; la carga
    # desempata distancias iguales o pedidos sin coordenadas.
    candidatos.sort(
        key=lambda item: (
            item[0] is None,
            item[0] if item[0] is not None else float("inf"),
            item[1],
            item[2],
        )
    )
    return candidatos[0][3]


def admite_asignacion_manual(
    pedido: PedidoParaDespachar,
    repartidor: RepartidorDisponible,
    *,
    radio_agrupacion_km: float = 1.5,
    max_por_viaje: int = 2,
) -> bool:
    """Indica si este pedido puede asignarse a mano a este repartidor.

    A diferencia de la planificación automática, una elección manual del
    personal no necesita coordenadas: conoce la dirección y decide. Se admite
    si el repartidor no tiene salida planificada, o si la salida tiene lugar y
    alguno de los destinos no tiene ubicación (no hay forma de medir cercanía).
    Solo cuando todos los destinos tienen ubicación se exige cercanía y zona
    (``elegir_repartidor``), para no mezclar destinos lejanos en un viaje.
    """
    salida = list(repartidor.pedidos_en_salida)
    if not salida:
        return True
    if len(salida) + 1 > max_por_viaje:
        return False
    if not pedido.tiene_ubicacion or not all(p.tiene_ubicacion for p in salida):
        return True
    return (
        elegir_repartidor(
            GrupoDeReparto(pedidos=[pedido]),
            [repartidor],
            radio_agrupacion_km=radio_agrupacion_km,
            max_por_viaje=max_por_viaje,
        )
        is not None
    )


@dataclass(slots=True)
class AsignacionPropuesta:
    """Resultado de planificar: un grupo con su repartidor elegido."""

    grupo: GrupoDeReparto
    repartidor: RepartidorDisponible | None
    distancia_km: float | None = None

    @property
    def asignable(self) -> bool:
        """Indica si se encontró un repartidor para el grupo."""
        return self.repartidor is not None


def planificar(
    pedidos: list[PedidoParaDespachar],
    repartidores: list[RepartidorDisponible],
    *,
    radio_agrupacion_km: float,
    radio_busqueda_km: float | None = None,
    max_por_viaje: int = 2,
) -> list[AsignacionPropuesta]:
    """Arma los grupos y les asigna repartidor, sin tocar la base.

    Cada salida admite hasta ``max_por_viaje`` pedidos. Una salida existente
    solo suma otro pedido si ambos destinos son cercanos y de la misma zona.
    """
    grupos = agrupar_pedidos(
        pedidos, radio_km=radio_agrupacion_km, max_por_viaje=max_por_viaje
    )

    cargas = {r.repartidor_id: r.pedidos_asignados for r in repartidores}
    pedidos_en_salida = {
        r.repartidor_id: list(r.pedidos_en_salida) for r in repartidores
    }
    propuestas: list[AsignacionPropuesta] = []

    def asignar(grupo: GrupoDeReparto) -> RepartidorDisponible | None:
        candidatos = [
            replace(
                repartidor,
                pedidos_asignados=cargas[repartidor.repartidor_id],
                pedidos_en_salida=tuple(pedidos_en_salida[repartidor.repartidor_id]),
            )
            for repartidor in repartidores
        ]
        elegido = elegir_repartidor(
            grupo,
            candidatos,
            radio_busqueda_km=radio_busqueda_km,
            radio_agrupacion_km=radio_agrupacion_km,
            max_por_viaje=max_por_viaje,
        )
        if elegido is not None:
            cargas[elegido.repartidor_id] += grupo.cantidad
            pedidos_en_salida[elegido.repartidor_id].extend(grupo.pedidos)
        return elegido

    for grupo in grupos:
        elegido = asignar(grupo)
        if elegido is None and grupo.cantidad > 1:
            # Si ningún candidato puede llevar el par, cada pedido todavía
            # puede salir individualmente con un repartidor que tenga lugar.
            for pedido in grupo.pedidos:
                individual = GrupoDeReparto(pedidos=[pedido])
                repartidor = asignar(individual)
                propuestas.append(
                    AsignacionPropuesta(
                        grupo=individual,
                        repartidor=repartidor,
                        distancia_km=individual.distancia_desde(repartidor)
                        if repartidor else None,
                    )
                )
            continue
        propuestas.append(
            AsignacionPropuesta(
                grupo=grupo,
                repartidor=elegido,
                distancia_km=grupo.distancia_desde(elegido) if elegido else None,
            )
        )

    return propuestas
