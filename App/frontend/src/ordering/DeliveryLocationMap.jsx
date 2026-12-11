import { useEffect, useRef, useState } from 'react';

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

export default function DeliveryLocationMap({ zone, location, onChange, disabled = false }) {
  const [center, setCenter] = useState(zoneCenters[zone] || zoneCenters.Ensenada);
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
      setCenter(fromWorld(start.x - deltaX, start.y - deltaY, zoom));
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

  return <div className="space-y-2">
    <p className="text-sm">Tocá el punto exacto de entrega. Arrastrá el mapa para moverte.</p>
    <div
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
    </div>
    <div className="grid grid-cols-2 gap-3">
      <label className="block space-y-1 text-sm font-bold text-monu-dark">
        <span>Latitud</span>
        <input
          type="number"
          min="-90"
          max="90"
          step="any"
          value={location?.lat ?? ''}
          disabled={disabled}
          onChange={(event) => {
            const lat = event.target.value === '' ? null : Number(event.target.value);
            if (lat != null && lat >= -90 && lat <= 90 && location?.lng != null) {
              setCenter([lat, location.lng]);
            }
            onChange({ lat, lng: location?.lng ?? null });
          }}
          className="w-full min-h-11 rounded-xl border border-monu-green/20 px-3 text-base"
        />
      </label>
      <label className="block space-y-1 text-sm font-bold text-monu-dark">
        <span>Longitud</span>
        <input
          type="number"
          min="-180"
          max="180"
          step="any"
          value={location?.lng ?? ''}
          disabled={disabled}
          onChange={(event) => {
            const lng = event.target.value === '' ? null : Number(event.target.value);
            if (lng != null && lng >= -180 && lng <= 180 && location?.lat != null) {
              setCenter([location.lat, lng]);
            }
            onChange({ lat: location?.lat ?? null, lng });
          }}
          className="w-full min-h-11 rounded-xl border border-monu-green/20 px-3 text-base"
        />
      </label>
    </div>
    <p className="text-xs text-monu-text/70">El mapa carga teselas de OpenStreetMap. La ubicación se adjunta al pedido para organizar el reparto.</p>
  </div>;
}
