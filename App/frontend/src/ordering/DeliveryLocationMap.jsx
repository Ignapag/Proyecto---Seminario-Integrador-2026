import { useEffect, useRef, useState } from 'react';
import { LocateFixed } from 'lucide-react';
import GoogleLocationMap from './GoogleLocationMap';

const zoneCenters = {
  Ensenada: [-34.86, -57.907],
  'El Dique': [-34.87, -57.948],
  'Punta Lara': [-34.815, -57.97],
};

const tileSize = 256;
const initialZoom = 13;

function toWorld([lat, lng], zoom) {
  const scale = tileSize * 2 ** zoom;
  const boundedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sin = Math.sin((boundedLat * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

function fromWorld(x, y, zoom) {
  const scale = tileSize * 2 ** zoom;
  const wrappedX = ((x % scale) + scale) % scale;
  const boundedY = Math.max(0, Math.min(scale, y));
  const n = Math.PI - (2 * Math.PI * boundedY) / scale;
  return {
    lat: (180 / Math.PI) * Math.atan(Math.sinh(n)),
    lng: (wrappedX / scale) * 360 - 180,
  };
}

const googleMapsKey = import.meta.env?.VITE_GOOGLE_MAPS_API_KEY || '';

// Selector del destino de entrega: Google Maps si hay clave configurada; si no, o si
// Google no está disponible, el mapa propio sobre OpenStreetMap. El cliente elige el
// punto tocando el mapa o con su ubicación actual; las coordenadas no se muestran.
export default function DeliveryLocationMap({ zone, location, onChange, disabled = false }) {
  const [googleUnavailable, setGoogleUnavailable] = useState(!googleMapsKey);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState('');
  const center = zoneCenters[zone] || zoneCenters.Ensenada;

  // Alternativa sin arrastre ni puntero: toma la posición del dispositivo.
  const useCurrentLocation = () => {
    if (!globalThis.navigator?.geolocation) { setLocateError('Tu navegador no permite obtener la ubicación. Marcá el punto en el mapa.'); return; }
    setLocating(true);
    setLocateError('');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { setLocating(false); onChange({ lat: coords.latitude, lng: coords.longitude }); },
      () => { setLocating(false); setLocateError('No pudimos obtener tu ubicación. Revisá el permiso del navegador o marcá el punto en el mapa.'); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  };

  return <div className="space-y-2">
    <p className="text-sm">Tocá el mapa en el punto exacto de entrega{googleUnavailable ? '. Arrastrá el mapa para moverte' : ''}.</p>
    {googleUnavailable
      ? <OsmLocationMap center={center} location={location} onChange={onChange} disabled={disabled} />
      : <GoogleLocationMap apiKey={googleMapsKey} center={center} location={location} onChange={onChange} disabled={disabled} onUnavailable={() => setGoogleUnavailable(true)} />}
    <button type="button" onClick={useCurrentLocation} disabled={disabled || locating} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-monu-green/30 bg-white px-4 text-sm font-bold text-monu-dark hover:bg-monu-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-monu-green disabled:opacity-60">
      <LocateFixed aria-hidden="true" className="size-4" />{locating ? 'Buscando tu ubicación…' : 'Usar mi ubicación actual'}
    </button>
    {locateError && <p role="alert" className="text-sm text-red-800">{locateError}</p>}
    {Number.isFinite(location?.lat) && Number.isFinite(location?.lng) && <p role="status" className="text-sm text-green-900">Punto de entrega marcado.</p>}
    <p className="text-xs text-monu-text/70">La ubicación se adjunta al pedido para organizar el reparto.</p>
  </div>;
}

function OsmLocationMap({ center: initialCenter, location, onChange, disabled }) {
  const [center, setCenter] = useState(initialCenter);
  const [zoom, setZoom] = useState(initialZoom);
  const [size, setSize] = useState({ width: 640, height: 256 });
  const mapRef = useRef(null);
  const pointer = useRef(null);
  const hasLocation = Number.isFinite(location?.lat) && Number.isFinite(location?.lng);
  const centerWorld = toWorld(center, zoom);
  const originX = centerWorld.x - size.width / 2;
  const originY = centerWorld.y - size.height / 2;
  const firstTileX = Math.floor(originX / tileSize);
  const firstTileY = Math.floor(originY / tileSize);
  const lastTileX = Math.floor((originX + size.width) / tileSize);
  const lastTileY = Math.floor((originY + size.height) / tileSize);
  const marker = hasLocation ? toWorld([location.lat, location.lng], zoom) : null;
  const markerHidden = marker && (marker.x < originX || marker.x > originX + size.width
    || marker.y < originY || marker.y > originY + size.height);

  // Un punto fijado fuera de la vista (por ejemplo, con la ubicación actual) centra el mapa.
  useEffect(() => {
    if (markerHidden) setCenter([location.lat, location.lng]);
  }, [markerHidden, location?.lat, location?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const element = mapRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const startPointer = (event) => {
    if (disabled || event.button !== 0 || event.target.closest('button, a')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      center,
      moved: false,
    };
  };

  const movePointer = (event) => {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    const deltaX = event.clientX - active.x;
    const deltaY = event.clientY - active.y;
    if (Math.abs(deltaX) + Math.abs(deltaY) > 4) active.moved = true;
    if (active.moved) {
      const start = toWorld(active.center, zoom);
      // El centro se guarda como [lat, lng], el formato que espera toWorld.
      const next = fromWorld(start.x - deltaX, start.y - deltaY, zoom);
      setCenter([next.lat, next.lng]);
    }
  };

  const finishPointer = (event) => {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    if (!active.moved && !disabled) {
      const bounds = event.currentTarget.getBoundingClientRect();
      const world = toWorld(center, zoom);
      onChange(fromWorld(
        world.x + event.clientX - bounds.left - bounds.width / 2,
        world.y + event.clientY - bounds.top - bounds.height / 2,
        zoom,
      ));
    }
    pointer.current = null;
  };

  const tiles = [];
  for (let x = firstTileX; x <= lastTileX; x += 1) {
    for (let y = firstTileY; y <= lastTileY; y += 1) {
      if (y < 0 || y >= 2 ** zoom) continue;
      const wrappedX = ((x % (2 ** zoom)) + 2 ** zoom) % 2 ** zoom;
      tiles.push(
        <img
          key={`${zoom}-${wrappedX}-${y}`}
          src={`https://${['a', 'b', 'c'][(wrappedX + y) % 3]}.tile.openstreetmap.org/${zoom}/${wrappedX}/${y}.png`}
          alt=""
          aria-hidden="true"
          draggable="false"
          className="pointer-events-none absolute max-w-none select-none"
          style={{
            left: x * tileSize - originX,
            top: y * tileSize - originY,
            width: tileSize,
            height: tileSize,
          }}
        />,
      );
    }
  }

  return <div
      ref={mapRef}
      role="region"
      aria-label="Mapa para seleccionar la ubicación de entrega"
      onPointerDown={startPointer}
      onPointerMove={movePointer}
      onPointerUp={finishPointer}
      onPointerCancel={() => { pointer.current = null; }}
      className="relative h-64 w-full touch-none select-none overflow-hidden rounded-xl border border-monu-green/30 bg-monu-cream"
      style={{ cursor: disabled ? 'default' : 'grab' }}
    >
      {tiles}
      {marker && marker.x >= originX && marker.x <= originX + size.width
        && marker.y >= originY && marker.y <= originY + size.height
        && <span
          aria-label="Punto de entrega seleccionado"
          className="pointer-events-none absolute z-10 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-monu-green shadow"
          style={{ left: marker.x - originX, top: marker.y - originY }}
        />}
      <div className="absolute right-2 top-2 z-20 flex flex-col overflow-hidden rounded-lg border border-monu-green/30 bg-white shadow">
        <button type="button" disabled={disabled || zoom >= 18} aria-label="Acercar mapa" onClick={() => setZoom((value) => Math.min(18, value + 1))} className="min-h-11 min-w-11 text-xl font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-monu-green">+</button>
        <button type="button" disabled={disabled || zoom <= 10} aria-label="Alejar mapa" onClick={() => setZoom((value) => Math.max(10, value - 1))} className="min-h-11 min-w-11 border-t text-xl font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-monu-green">−</button>
      </div>
      <a
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
        className="absolute bottom-1 right-1 z-20 bg-white/90 px-1 text-[11px] text-monu-dark underline"
      >
        © OpenStreetMap
      </a>
    </div>;
}
