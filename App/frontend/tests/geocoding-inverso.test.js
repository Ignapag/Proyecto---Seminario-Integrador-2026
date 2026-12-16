import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { addressFromGoogle, addressFromNominatim, reverseGeocode } from '../src/ordering/geocoding.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.google;
});

// Google Maps cargado con un Geocoder que responde los resultados indicados.
const installGoogle = (results, calls = []) => {
  globalThis.google = { maps: { Geocoder: class {
    async geocode(request) { calls.push(request); return { results }; }
  } } };
  return calls;
};

test('extrae calle y altura de los componentes de Google y de Nominatim', () => {
  assert.deepEqual(addressFromGoogle([
    { long_name: '1234', types: ['street_number'] },
    { long_name: 'Avenida Horacio Cestino', types: ['route'] },
    { long_name: 'Ensenada', types: ['locality', 'political'] },
  ]), { calle: 'Avenida Horacio Cestino', numero: '1234' });
  assert.deepEqual(addressFromGoogle(undefined), { calle: '', numero: '' });
  assert.deepEqual(addressFromNominatim({ road: 'Calle 7', house_number: '450', town: 'Ensenada' }), { calle: 'Calle 7', numero: '450' });
  assert.deepEqual(addressFromNominatim({ pedestrian: 'Paseo Costero' }), { calle: 'Paseo Costero', numero: '' });
});

test('con Google usa el primer resultado con calle, aunque el primero sea un código plus', async () => {
  const calls = installGoogle([
    { address_components: [{ long_name: 'XQ7M+2C', types: ['plus_code'] }] },
    { address_components: [{ long_name: '88', types: ['street_number'] }, { long_name: 'Calle 128', types: ['route'] }] },
  ]);
  globalThis.fetch = () => assert.fail('no debe consultar Nominatim si Google respondió');
  assert.deepEqual(await reverseGeocode({ lat: -34.861111, lng: -57.911111 }), { calle: 'Calle 128', numero: '88' });
  assert.deepEqual(calls, [{ location: { lat: -34.861111, lng: -57.911111 } }]);
  // El mismo punto (a menos de un metro) se responde desde la caché.
  assert.deepEqual(await reverseGeocode({ lat: -34.8611112, lng: -57.9111108 }), { calle: 'Calle 128', numero: '88' });
  assert.equal(calls.length, 1);
});

test('sin Google consulta Nominatim inverso y devuelve null si el punto no tiene calle', async () => {
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(new URL(url));
    return { ok: true, json: async () => ({ address: { suburb: 'Isla Santiago' } }) };
  };
  assert.equal(await reverseGeocode({ lat: -34.83, lng: -57.88 }), null);
  assert.equal(urls.length, 1);
  assert.equal(urls[0].pathname, '/reverse');
  assert.equal(urls[0].searchParams.get('lat'), '-34.83');
  assert.equal(urls[0].searchParams.get('lon'), '-57.88');
});

test('si Google falla por la clave, cae en Nominatim; si Nominatim falla, lanza', async () => {
  globalThis.google = { maps: { Geocoder: class { async geocode() { throw new Error('REQUEST_DENIED'); } } } };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ address: { road: 'Calle 51', house_number: '' } }) });
  assert.deepEqual(await reverseGeocode({ lat: -34.85, lng: -57.9 }), { calle: 'Calle 51', numero: '' });

  globalThis.fetch = async () => ({ ok: false, status: 503 });
  await assert.rejects(reverseGeocode({ lat: -34.86, lng: -57.95 }), /No se pudo consultar la ubicación/);
});
