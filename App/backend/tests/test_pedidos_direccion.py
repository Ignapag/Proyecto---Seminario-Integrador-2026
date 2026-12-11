"""Validación de coordenadas opcionales para direcciones de delivery."""

import pytest
from pydantic import ValidationError

from app.modules.pedidos.presentation.esquemas import DireccionPedidoEntrada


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
