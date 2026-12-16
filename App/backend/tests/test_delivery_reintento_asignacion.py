"""Reintento automático de la asignación cuando un repartidor queda libre o se mueve.

Sin base: dobles del repositorio, de la autoridad de pedidos y de la conexión, para
verificar cuándo se dispara, que corre como sistema en un savepoint y que un fallo
no deshace la operación que lo disparó.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime

import pytest

from app.modules.delivery.application import servicio_delivery as modulo
from app.modules.delivery.application.servicio_delivery import ServicioDelivery


class Savepoint:
    """Registra la apertura del savepoint y si terminó confirmado o revertido."""

    def __init__(self, registro: list[str]) -> None:
        self.registro = registro

    async def __aenter__(self):
        self.registro.append("savepoint")

    async def __aexit__(self, tipo, *_):
        self.registro.append("revertido" if tipo else "liberado")
        return False


class Conexion:
    def __init__(self) -> None:
        self.registro: list[str] = []

    def transaction(self) -> Savepoint:
        return Savepoint(self.registro)


class UoW:
    def __init__(self, conexion: Conexion | None) -> None:
        if conexion is not None:
            self.conn = conexion


class Repositorio:
    async def pedido_pago_completo(self, pedido_id: int) -> bool:
        return True

    async def cambiar_estado_envio(self, envio_id: int, estado: str) -> None:
        return None

    async def actualizar_ubicacion_operativa(self, repartidor_id, lat, lng) -> bool:
        return True


class Pedidos:
    async def cambiar_estado(self, *args, **kwargs) -> dict:
        return {}


@pytest.fixture(autouse=True)
def sin_auditoria(monkeypatch):
    async def registrar(*args, **kwargs):
        return None

    monkeypatch.setattr(modulo.auditoria, "registrar", registrar)


def servicio_con(*, cierra_viaje: bool = True, falla: Exception | None = None, conexion=None):
    """Servicio con el envío listo para entregar y la planificación instrumentada."""
    conexion = Conexion() if conexion is None else conexion
    servicio = ServicioDelivery(UoW(conexion or None), Repositorio(), Pedidos())
    servicio.planificaciones = []

    async def envio_bloqueado(envio_id, usuario_id, rol):
        envio = {"id": envio_id, "pedido_id": 40, "viaje_id": 7, "estado": "EN_CAMINO"}
        viaje = {"id": 7, "estado": "EN_RUTA", "salida_en": datetime.now(UTC), "repartidor_id": 9}
        return envio, viaje

    async def cerrar_si_resuelto(viaje, usuario_id):
        return cierra_viaje

    async def planificar_y_asignar(**kwargs):
        servicio.planificaciones.append(kwargs)
        if falla is not None:
            raise falla

    servicio._envio_bloqueado = envio_bloqueado
    servicio._cerrar_si_resuelto = cerrar_si_resuelto
    servicio.planificar_y_asignar = planificar_y_asignar
    return servicio, conexion


async def test_entrega_que_libera_al_repartidor_reasigna_como_sistema_en_un_savepoint():
    servicio, conexion = servicio_con(cierra_viaje=True)

    resultado = await servicio.registrar_entrega(5, usuario_id=9, rol="REPARTIDOR")

    assert resultado["viaje_finalizado"] is True
    # Sin usuario ni rol: la asignación es del sistema, no del repartidor que entregó.
    assert servicio.planificaciones == [{}]
    assert conexion.registro == ["savepoint", "liberado"]


async def test_entrega_con_viaje_abierto_no_reintenta():
    servicio, conexion = servicio_con(cierra_viaje=False)

    await servicio.registrar_entrega(5, usuario_id=9, rol="REPARTIDOR")

    assert servicio.planificaciones == []
    assert conexion.registro == []


async def test_un_fallo_al_reasignar_no_deshace_la_entrega(caplog):
    servicio, conexion = servicio_con(falla=RuntimeError("bloqueo"))

    with caplog.at_level(logging.ERROR, logger="monuburger.delivery"):
        resultado = await servicio.registrar_entrega(5, usuario_id=9, rol="REPARTIDOR")

    assert resultado == {"envio_id": 5, "pedido_id": 40, "viaje_finalizado": True}
    assert conexion.registro == ["savepoint", "revertido"]
    assert "pedidos en espera tras cerrar un viaje" in caplog.text


async def test_actualizar_la_ubicacion_reintenta_la_asignacion():
    servicio, conexion = servicio_con()

    resultado = await servicio.actualizar_ubicacion_operativa(
        repartidor_id=9, lat=-34.86, lng=-57.91, usuario_id=9, rol="REPARTIDOR"
    )

    assert resultado == {"actualizado": True}
    assert servicio.planificaciones == [{}]
    assert conexion.registro == ["savepoint", "liberado"]


async def test_sin_conexion_propia_reintenta_igual():
    servicio, _ = servicio_con(conexion=False)

    await servicio.actualizar_ubicacion_operativa(
        repartidor_id=9, lat=-34.86, lng=-57.91, usuario_id=9, rol="REPARTIDOR"
    )

    assert servicio.planificaciones == [{}]
