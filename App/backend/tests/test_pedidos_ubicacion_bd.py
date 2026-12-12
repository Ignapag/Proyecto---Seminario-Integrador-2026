"""Validacion de cobertura del checkout contra la base real (SQL, sin repositorio falso)."""

from __future__ import annotations

import pytest

from app.modules.pedidos.infrastructure.repositorio_sql import RepositorioPedidosSQL

ENSENADA_CENTRO = (-34.860, -57.907)
LA_PLATA_CENTRO = (-34.9215, -57.9545)  # fuera de toda zona de cobertura


@pytest.mark.asyncio
async def test_punto_dentro_de_cobertura_devuelve_la_zona(uow):
    resultado = await RepositorioPedidosSQL(uow).validar_ubicacion_delivery(*ENSENADA_CENTRO)

    assert resultado["cubierta"] is True
    assert resultado["zona"]["nombre"] == "Ensenada"
    assert resultado["punto_encuentro"] is None


@pytest.mark.asyncio
async def test_punto_fuera_de_cobertura_propone_punto_de_encuentro(uow):
    """Antes fallaba con 500: la consulta llamaba a una funcion SQL inexistente."""
    resultado = await RepositorioPedidosSQL(uow).validar_ubicacion_delivery(*LA_PLATA_CENTRO)

    assert resultado["cubierta"] is False
    assert resultado["zona"] is None
    punto = resultado["punto_encuentro"]
    assert punto is not None
    assert punto["distancia_km"] > 0
    assert {"id", "nombre", "lat", "lng", "zona_nombre"} <= punto.keys()
