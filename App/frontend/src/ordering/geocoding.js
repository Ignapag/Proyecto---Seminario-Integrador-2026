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

// --- Entrecalles y altura con OpenStreetMap (Overpass) --------------------------------
// Es un complemento: si Overpass no responde, la dirección se completa igual, sin entrecalles.
const OVERPASS_URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const STREET_TYPES = 'trunk|primary|secondary|tertiary|unclassified|residential|living_street|pedestrian';
// Más lejos que esto, el punto no está sobre una calle (un predio, un parque o el río).
const MAX_STREET_DISTANCE_M = 120;
const MAX_HOUSE_DISTANCE_M = 60;

/** Nombre comparable de una calle: sin tildes, mayúsculas ni el prefijo "calle"/"avenida". */
export function streetKey(name) {
  return (name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(calle|avenida|av)\b\.?/g, ' ').replace(/\s+/g, ' ').trim();
}

// Proyección local en metros alrededor del punto (suficiente para unos cientos de metros).
function toMeters(origin) {
  const kx = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return ({ lat, lon }) => ({ x: (lon - origin.lng) * kx, y: (lat - origin.lat) * 110540 });
}

// Distancia del origen (el punto marcado) al segmento a-b.
function distanceToSegment(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / length2)) : 0;
  return Math.hypot(a.x + t * dx, a.y + t * dy);
}

/**
 * Calle más cercana al punto, sus entrecalles (la esquina más próxima a cada lado) y la
 * altura de OSM si hay una cerca, a partir de los elementos de Overpass. `streetHint` es la
 * calle que dio el geocodificador: si está entre las cercanas, se toma esa.
 */
export function streetContext(elements, point, streetHint = '') {
  const meters = toMeters(point);
  const ways = (elements || [])
    .filter((element) => element.type === 'way' && element.tags?.highway && element.tags?.name
      && element.nodes?.length > 1 && element.geometry?.length === element.nodes.length)
    .map((element) => ({ name: element.tags.name, key: streetKey(element.tags.name), nodes: element.nodes, points: element.geometry.map(meters) }));
  const segments = ways.flatMap((way) => way.points.slice(1).map((end, index) => (
    { way, start: way.points[index], end, distance: distanceToSegment(way.points[index], end) })));
  const nearest = (list) => list.reduce((best, item) => (!best || item.distance < best.distance ? item : best), null);
  const hint = streetKey(streetHint);
  const closest = (hint && nearest(segments.filter((segment) => segment.way.key === hint))) || nearest(segments);
  if (!closest || closest.distance > MAX_STREET_DISTANCE_M) return null;

  const main = closest.way;
  const length = Math.hypot(closest.end.x - closest.start.x, closest.end.y - closest.start.y) || 1;
  const direction = { x: (closest.end.x - closest.start.x) / length, y: (closest.end.y - closest.start.y) / length };
  // Esquinas: nodos compartidos entre la calle (todos sus tramos) y otra calle con otro nombre.
  const mainNodes = new Map();
  ways.filter((way) => way.key === main.key).forEach((way) => way.nodes.forEach((id, index) => mainNodes.set(id, way.points[index])));
  const corners = ways.filter((way) => way.key !== main.key).flatMap((way) => way.nodes
    .filter((id) => mainNodes.has(id))
    .map((id) => {
      const position = mainNodes.get(id);
      return { name: way.name, key: way.key, along: position.x * direction.x + position.y * direction.y };
    }));
  const closestOnSide = (sign) => corners.filter((corner) => sign * corner.along > 1)
    .reduce((best, corner) => (!best || sign * corner.along < sign * best.along ? corner : best), null);
  const sides = [closestOnSide(-1), closestOnSide(1)].filter(Boolean);
  const between = sides.length === 2 && sides[0].key === sides[1].key
    ? [Math.abs(sides[0].along) <= Math.abs(sides[1].along) ? sides[0] : sides[1]] : sides;

  // Altura: la dirección cargada en OSM más cercana sobre esa misma calle.
  const house = (elements || [])
    .filter((element) => element.tags?.['addr:housenumber'] && streetKey(element.tags['addr:street']) === main.key)
    .map((element) => {
      const where = element.type === 'node' ? { lat: element.lat, lon: element.lon } : element.center;
      if (!Number.isFinite(where?.lat) || !Number.isFinite(where?.lon)) return null;
      const position = meters(where);
      return { numero: element.tags['addr:housenumber'], distance: Math.hypot(position.x, position.y) };
    })
    .filter((candidate) => candidate && candidate.distance <= MAX_HOUSE_DISTANCE_M)
    .reduce((best, candidate) => (!best || candidate.distance < best.distance ? candidate : best), null);

  return { calle: main.name, numero: house?.numero || '', entre: between.map((corner) => corner.name) };
}

async function overpassElements({ lat, lng }, signal) {
  const at = `${lat.toFixed(6)},${lng.toFixed(6)}`;
  const data = `[out:json][timeout:10];way(around:300,${at})[highway~"^(${STREET_TYPES})$"][name];out body geom;`
    + `nwr(around:${MAX_HOUSE_DISTANCE_M},${at})["addr:housenumber"];out center tags;`;
  for (const url of OVERPASS_URLS) {
    try {
      const response = await fetch(url, { method: 'POST', body: new URLSearchParams({ data }), signal });
      if (response.ok) return (await response.json())?.elements || [];
    } catch (failure) {
      if (signal?.aborted) throw failure;
    }
  }
  return null; // Ningún servidor respondió: se sigue sin entrecalles.
}

/** Texto de las entrecalles para mostrar y adjuntar como referencia del domicilio. */
export function crossStreetsLabel(entre = []) {
  if (entre.length >= 2) return `Entre ${entre[0]} y ${entre[1]}`;
  return entre.length === 1 ? `Cerca de ${entre[0]}` : '';
}

/**
 * Devuelve `{ calle, numero, entre }` del punto marcado: `numero` vacío si ningún servicio
 * conoce la altura y `entre` con 0 a 2 calles. `null` si no hay una calle en ese punto; lanza
 * solo si no respondió ningún servicio.
 */
export async function reverseGeocode({ lat, lng }, signal) {
  // Cinco decimales son ~1 m: dos toques sobre el mismo lugar comparten la consulta.
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  if (reverseCache.has(key)) return reverseCache.get(key);
  const [geocoded, elements] = await Promise.all([
    (async () => {
      const google = await reverseGoogle({ lat, lng }, signal);
      return google !== undefined ? google : reverseNominatim({ lat, lng }, signal);
    })().catch((failure) => { if (signal?.aborted) throw failure; return failure; }),
    overpassElements({ lat, lng }, signal),
  ]);
  const failed = geocoded instanceof Error;
  const base = failed ? null : geocoded;
  const context = elements ? streetContext(elements, { lat, lng }, base?.calle) : null;
  const calle = base?.calle || context?.calle || '';
  if (!calle) {
    if (failed && !elements) throw geocoded;
    return null;
  }
  // Las entrecalles valen solo si se calcularon sobre la misma calle que se informa.
  const sameStreet = context && streetKey(context.calle) === streetKey(calle);
  const result = {
    calle,
    numero: base?.numero || (sameStreet ? context.numero : '') || '',
    entre: sameStreet ? context.entre.filter((name) => streetKey(name) !== streetKey(calle)) : [],
  };
  // Un resultado incompleto (algún servicio falló) no se guarda: otro toque puede completarlo.
  if (!failed && elements) reverseCache.set(key, result);
  return result;
}
