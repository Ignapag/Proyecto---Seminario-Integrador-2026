"""El cambio a LISTO dispara delivery solo para pedidos de entrega."""

from datetime import UTC, datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.modules.delivery.presentation.dependencias import obtener_servicio_delivery
from app.modules.pedidos.presentation.dependencias import obtener_servicio_pedidos
from app.modules.pedidos.presentation.router import router
from app.modules.usuarios.domain.entidades import ClaimsSesion, Rol
from app.modules.usuarios.presentation.dependencias import sesion_vigente


@pytest.mark.parametrize(
    "tipo_entrega,espera_planificacion",
    [("DELIVERY", True), ("RETIRO", False)],
)
def test_pedido_listo_dispara_planificacion_solo_para_delivery(
    tipo_entrega, espera_planificacion
):
    fila = {
        "id": 12,
        "numero": 12,
        "cliente_id": 3,
        "cliente": "Cliente",
        "tipo_entrega": tipo_entrega,
        "direccion_id": 5 if tipo_entrega == "DELIVERY" else None,
        "estado": "LISTO",
        "subtotal": "100",
        "costo_envio": "0",
        "total": "100",
        "observaciones": None,
        "creado_en": datetime(2026, 10, 22, tzinfo=UTC),
        "items": [],
    }

    class ServicioPedidos:
        async def cambiar_estado(self, *args, **kwargs):
            return fila

        async def detalle(self, *args, **kwargs):
            return fila

    class ServicioDelivery:
        llamadas = 0

        async def planificar_y_asignar(self, **kwargs):
            self.llamadas += 1

    servicio_delivery = ServicioDelivery()
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[sesion_vigente] = lambda: ClaimsSesion(
        1, Rol.EMPLEADO, "prueba", frozenset({"pedidos.cambiar_estado"})
    )
    app.dependency_overrides[obtener_servicio_pedidos] = ServicioPedidos
    app.dependency_overrides[obtener_servicio_delivery] = lambda: servicio_delivery

    with TestClient(app) as api:
        respuesta = api.patch("/api/pedidos/12/estado", json={"estado": "LISTO"})

    assert respuesta.status_code == 200, respuesta.text
    assert servicio_delivery.llamadas == int(espera_planificacion)
