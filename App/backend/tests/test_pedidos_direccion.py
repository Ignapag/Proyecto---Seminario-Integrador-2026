"""Validación de coordenadas opcionales para direcciones de delivery."""

import pytest
from pydantic import ValidationError

from app.errores import DatosInvalidos
from app.modules.pedidos.application.servicio_pedidos import ServicioPedidos
from app.modules.pedidos.presentation.esquemas import DireccionPedidoEntrada


class RepositorioGeoStub:
    def __init__(self, resultado):
        self.resultado = resultado
        self.consultas = []

    async def validar_ubicacion_delivery(self, lat, lng, punto_encuentro_id=None):
        self.consultas.append((lat, lng, punto_encuentro_id))
        return self.resultado


def test_direccion_acepta_coordenadas_pares_del_mapa():
    direccion = DireccionPedidoEntrada(
        calle="Calle 1", localidad="Ensenada", lat=-34.86, lng=-57.907
    )

    assert direccion.lat == -34.86
    assert direccion.lng == -57.907


def test_direccion_historica_sin_coordenadas_sigue_siendo_compatible():
    direccion = DireccionPedidoEntrada(calle="Calle 1", localidad="Ensenada")

    assert direccion.lat is None
    assert direccion.lng is None


@pytest.mark.parametrize("coordenadas", [{"lat": -34.86}, {"lng": -57.907}])
def test_direccion_rechaza_coordenadas_incompletas(coordenadas):
    with pytest.raises(ValidationError):
        DireccionPedidoEntrada(calle="Calle 1", localidad="Ensenada", **coordenadas)


@pytest.mark.parametrize("lat,lng", [(91, 0), (0, 181)])
def test_direccion_rechaza_coordenadas_fuera_de_rango(lat, lng):
    with pytest.raises(ValidationError):
        DireccionPedidoEntrada(calle="Calle 1", localidad="Ensenada", lat=lat, lng=lng)


def test_direccion_rechaza_punto_de_encuentro_sin_coordenadas():
    with pytest.raises(ValidationError):
        DireccionPedidoEntrada(
            calle="Calle 1", localidad="Ensenada", punto_encuentro_id=1
        )


@pytest.mark.asyncio
async def test_validacion_de_pin_devuelve_propuesta_fuera_de_cobertura():
    resultado = {
        "cubierta": False,
        "zona": None,
        "punto_encuentro": {"id": 3, "nombre": "Hospital Municipal Punta Lara"},
    }
    repo = RepositorioGeoStub(resultado)
    servicio = ServicioPedidos(repo, stock=None)

    assert await servicio.validar_ubicacion_delivery(-34.81, -57.90) == resultado
    assert repo.consultas == [(-34.81, -57.90, None)]


@pytest.mark.asyncio
async def test_validacion_rechaza_punto_de_encuentro_no_disponible():
    repo = RepositorioGeoStub(
        {"cubierta": False, "zona": None, "punto_encuentro": None}
    )
    servicio = ServicioPedidos(repo, stock=None)

    with pytest.raises(DatosInvalidos, match="punto de encuentro"):
        await servicio.validar_ubicacion_delivery(-34.81, -57.90, 3)
