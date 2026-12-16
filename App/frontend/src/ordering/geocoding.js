// Traduce entre la dirección del cliente y el punto del mapa, en los dos sentidos:
// dirección escrita -> punto (geocodeAddress) y punto marcado -> calle y número
// (reverseGeocode). Usa el Geocoder de Google si Google Maps ya está cargado; si no, o
// si falla, Nominatim de OpenStreetMap. Nominatim admite como máximo una consulta por
// segundo y no permite búsquedas mientras se escribe: se consulta solo con la dirección
// completa o con un punto ya marcado, y cada resultado se cachea.

// Recuadro del área de reparto (Ensenada, Berisso y Punta Lara), sin La Plata.
const area = { oeste: -57.99, norte: -34.79, este: -57.84, sur: -34.895 };
const cache = new Map();
const reverseCache = new Map();
let lastRequest = 0;

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

async function geocodeGoogle(query, signal) {
  const maps = globalThis.google?.maps;
  if (!maps?.Geocoder) return undefined;
  try {
    const { results } = await new maps.Geocoder().geocode({
      address: query,
      componentRestrictions: { country: 'AR' },
      bounds: { west: area.oeste, north: area.norte, east: area.este, south: area.sur },
    });
    if (signal?.aborted) throw signal.reason;
    const best = results?.[0];
    if (!best) return null;
    return {
      lat: best.geometry.location.lat(),
      lng: best.geometry.location.lng(),
      exacto: ['ROOFTOP', 'RANGE_INTERPOLATED'].includes(best.geometry.location_type),
    };
  } catch (failure) {
    if (signal?.aborted) throw failure;
    return undefined; // Geocoding API no habilitada en la clave: se usa Nominatim.
  }
}

// Respeta el límite de Nominatim (una consulta por segundo) entre todas las búsquedas.
async function throttleNominatim(signal) {
  const pause = 1100 - (Date.now() - lastRequest);
  if (pause > 0) await wait(pause, signal);
  lastRequest = Date.now();
}

async function geocodeNominatim(query, localidad, signal) {
  await throttleNominatim(signal);
  const params = new URLSearchParams({
    q: query, format: 'jsonv2', limit: '1', countrycodes: 'ar', addressdetails: '1',
    viewbox: `${area.oeste},${area.norte},${area.este},${area.sur}`,
    // Sin localidad elegida, la búsqueda se limita al área para no caer en otra ciudad.
    bounded: localidad ? '0' : '1',
    'accept-language': 'es',
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { signal });
  if (!response.ok) throw new Error('No se pudo consultar la dirección');
  const [best] = await response.json();
  if (!best) return null;
  return { lat: Number(best.lat), lng: Number(best.lon), exacto: Boolean(best.address?.house_number) };
}

/**
 * Devuelve `{ lat, lng, exacto }` para la dirección, `null` si no se encontró, o lanza
 * si el servicio no respondió. `exacto` indica que se ubicó la altura y no solo la calle.
 */
export async function geocodeAddress({ calle, numero, localidad }, signal) {
  const query = [`${calle.trim()} ${numero.trim()}`, localidad, 'Buenos Aires', 'Argentina']
    .filter(Boolean).join(', ');
  if (cache.has(query)) return cache.get(query);
  const google = await geocodeGoogle(query, signal);
  const result = google !== undefined ? google : await geocodeNominatim(query, localidad, signal);
  cache.set(query, result);
  return result;
}

/** Calle y altura de los `address_components` de un resultado de Google. */
export function addressFromGoogle(components = []) {
  const part = (type) => components.find((component) => component.types?.includes(type))?.long_name || '';
  return { calle: part('route'), numero: part('street_number') };
}

/** Calle y altura del objeto `address` de una respuesta de Nominatim. */
export function addressFromNominatim(address = {}) {
  return {
    calle: address.road || address.pedestrian || address.residential || address.footway || '',
    numero: address.house_number || '',
  };
}

async function reverseGoogle({ lat, lng }, signal) {
  const maps = globalThis.google?.maps;
  if (!maps?.Geocoder) return undefined;
  try {
    const { results } = await new maps.Geocoder().geocode({ location: { lat, lng } });
    if (signal?.aborted) throw signal.reason;
    // El primer resultado puede ser un código plus o un comercio: se usa el primero con calle.
    for (const result of results ?? []) {
      const found = addressFromGoogle(result.address_components);
      if (found.calle) return found;
    }
    return null;
  } catch (failure) {
    if (signal?.aborted) throw failure;
    return undefined; // Geocoding API no habilitada en la clave: se usa Nominatim.
  }
}

async function reverseNominatim({ lat, lng }, signal) {
  await throttleNominatim(signal);
  const params = new URLSearchParams({
    lat: String(lat), lon: String(lng), format: 'jsonv2', zoom: '18', addressdetails: '1',
    'accept-language': 'es',
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`, { signal });
  if (!response.ok) throw new Error('No se pudo consultar la ubicación');
  const found = addressFromNominatim((await response.json())?.address);
  return found.calle ? found : null;
}

/**
 * Devuelve `{ calle, numero }` del punto marcado (`numero` puede venir vacío si el
 * servicio no conoce la altura), `null` si no hay una calle en ese punto, o lanza si
 * el servicio no respondió.
 */
export async function reverseGeocode({ lat, lng }, signal) {
  // Cinco decimales son ~1 m: dos toques sobre el mismo lugar comparten la consulta.
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  if (reverseCache.has(key)) return reverseCache.get(key);
  const google = await reverseGoogle({ lat, lng }, signal);
  const result = google !== undefined ? google : await reverseNominatim({ lat, lng }, signal);
  reverseCache.set(key, result);
  return result;
}
