import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  addressFromGoogle, addressFromNominatim, crossStreetsLabel, reverseGeocode, streetContext, streetKey,
} from '../src/ordering/geocoding.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.google;
});

// Cuadrícula sintética alrededor de un origen: x hacia el este y y hacia el norte, en metros.
const origin = { lat: -34.86, lng: -57.91 };
const at = (x, y) => ({
  lat: origin.lat + y / 110540,
  lon: origin.lng + x / (111320 * Math.cos((origin.lat * Math.PI) / 180)),
});
const way = (id, name, nodes) => ({
  type: 'way', id, tags: { highway: 'residential', name }, nodes: nodes.map(([node]) => node), geometry: nodes.map(([, x, y]) => at(x, y)),
});
// Calle 302 corre de oeste a este partida en dos tramos; la cruzan Calle 4 (x=-200),
// Calle 5 (x=-100) y Calle 6 (x=100).
const grid = [
  way(1, 'Calle 302', [[1, -200, 0], [2, -100, 0], [3, 0, 0]]),
  way(2, 'Calle 302', [[3, 0, 0], [4, 100, 0]]),
  way(3, 'Calle 4', [[1, -200, 0], [11, -200, 100]]),
  way(4, 'Calle 5', [[12, -100, -100], [2, -100, 0], [13, -100, 100]]),
  way(5, 'Calle 6', [[14, 100, -100], [4, 100, 0], [15, 100, 100]]),
  { type: 'node', id: 21, ...at(12, 8), tags: { 'addr:street': 'Calle 302', 'addr:housenumber': '312' } },
  { type: 'node', id: 22, ...at(-95, 5), tags: { 'addr:street': 'Calle 5', 'addr:housenumber': '900' } },
];
const pointAt = (x, y) => { const { lat, lon } = at(x, y); return { lat, lng: lon }; };
const json = (value, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => value });

// Responde Nominatim y Overpass por URL y registra cada consulta.
const installFetch = ({ nominatim, overpass }) => {
  const calls = [];
  globalThis.fetch = async (url) => {
    const target = new URL(url);
    calls.push(target);
    if (target.hostname === 'nominatim.openstreetmap.org') return nominatim();
    return overpass(target);
  };
  return calls;
};

test('extrae calle y altura de los componentes de Google y de Nominatim', () => {
  assert.deepEqual(addressFromGoogle([
    { long_name: '1234', types: ['street_number'] },
    { long_name: 'Avenida Horacio Cestino', types: ['route'] },
  ]), { calle: 'Avenida Horacio Cestino', numero: '1234' });
  assert.deepEqual(addressFromGoogle(undefined), { calle: '', numero: '' });
  assert.deepEqual(addressFromNominatim({ road: 'Calle 7', house_number: '450' }), { calle: 'Calle 7', numero: '450' });
  assert.deepEqual(addressFromNominatim({ pedestrian: 'Paseo Costero' }), { calle: 'Paseo Costero', numero: '' });
  assert.equal(streetKey('Avenida Almirante Brown'), streetKey('almirante brown'));
  assert.equal(streetKey('Calle 302'), '302');
});

test('las entrecalles son la esquina más cercana a cada lado, aunque la calle venga en tramos', () => {
  assert.deepEqual(streetContext(grid, pointAt(10, 5)), { calle: 'Calle 302', numero: '312', entre: ['Calle 5', 'Calle 6'] });
  // Entre Calle 4 y Calle 5 la altura cargada queda lejos: no se inventa un número.
  assert.deepEqual(streetContext(grid, pointAt(-150, -4)), { calle: 'Calle 302', numero: '', entre: ['Calle 4', 'Calle 5'] });
  // La calle del geocodificador tiene prioridad sobre la más cercana si está en la zona.
  assert.equal(streetContext(grid, pointAt(-92, 20), 'Calle 302').calle, 'Calle 302');
  assert.equal(streetContext(grid, pointAt(-92, 20)).calle, 'Calle 5');
  // Un punto lejos de toda calle (un predio o el río) no tiene calle.
  assert.equal(streetContext(grid, pointAt(0, 400)), null);
  assert.equal(crossStreetsLabel(['Calle 5', 'Calle 6']), 'Entre Calle 5 y Calle 6');
  assert.equal(crossStreetsLabel(['Calle 5']), 'Cerca de Calle 5');
  assert.equal(crossStreetsLabel([]), '');
});

test('Nominatim da la calle y Overpass completa altura y entrecalles', async () => {
  const calls = installFetch({
    nominatim: () => json({ address: { road: 'Calle 302' } }),
    overpass: () => json({ elements: grid }),
  });
  assert.deepEqual(await reverseGeocode(pointAt(10, 5)), { calle: 'Calle 302', numero: '312', entre: ['Calle 5', 'Calle 6'] });
  assert.equal(calls.filter((call) => call.pathname === '/reverse').length, 1);
  assert.equal(calls.filter((call) => call.pathname === '/api/interpreter').length, 1);
  // El mismo punto (a menos de un metro) se responde desde la caché.
  await reverseGeocode(pointAt(10.2, 5.1));
  assert.equal(calls.length, 2);
});

test('con Google usa el primer resultado con calle y su altura, y no consulta Nominatim', async () => {
  const requests = [];
  globalThis.google = { maps: { Geocoder: class {
    async geocode(request) {
      requests.push(request);
      return { results: [
        { address_components: [{ long_name: 'XQ7M+2C', types: ['plus_code'] }] },
        { address_components: [{ long_name: '318', types: ['street_number'] }, { long_name: 'Calle 302', types: ['route'] }] },
      ] };
    }
  } } };
  const calls = installFetch({ nominatim: () => assert.fail('no debe consultar Nominatim'), overpass: () => json({ elements: grid }) });
  assert.deepEqual(await reverseGeocode(pointAt(20, 5)), { calle: 'Calle 302', numero: '318', entre: ['Calle 5', 'Calle 6'] });
  assert.equal(requests.length, 1);
  assert.equal(calls.length, 1);
});

test('si Overpass no responde, completa la calle sin entrecalles y no lo guarda en caché', async () => {
  const calls = installFetch({ nominatim: () => json({ address: { road: 'Calle 51', house_number: '20' } }), overpass: () => json(null, false) });
  assert.deepEqual(await reverseGeocode(pointAt(40, 40)), { calle: 'Calle 51', numero: '20', entre: [] });
  assert.equal(calls.filter((call) => call.pathname === '/api/interpreter').length, 2, 'prueba el servidor alternativo');
  await reverseGeocode(pointAt(40, 40));
  assert.equal(calls.filter((call) => call.pathname === '/reverse').length, 2, 'un resultado incompleto se vuelve a consultar');
});

test('sin calle devuelve null; si no responde ningún servicio, lanza', async () => {
  installFetch({ nominatim: () => json({ address: { suburb: 'Isla Santiago' } }), overpass: () => json({ elements: [] }) });
  assert.equal(await reverseGeocode(pointAt(60, -60)), null);
  installFetch({ nominatim: () => json(null, false), overpass: () => json(null, false) });
  await assert.rejects(reverseGeocode(pointAt(70, -70)), /No se pudo consultar la ubicación/);
  // Si Nominatim falla pero Overpass conoce la calle, la dirección se completa igual.
  installFetch({ nominatim: () => json(null, false), overpass: () => json({ elements: grid }) });
  assert.deepEqual(await reverseGeocode(pointAt(-150, 3)), { calle: 'Calle 302', numero: '', entre: ['Calle 4', 'Calle 5'] });
});
