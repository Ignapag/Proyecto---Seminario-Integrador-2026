// Selector de destino sobre Google Maps. Se usa solo si hay VITE_GOOGLE_MAPS_API_KEY
// (clave pública de navegador, restringida por dominio en Google Cloud). Si la clave
// falla o el script no carga, avisa con `onUnavailable` para volver al mapa alternativo.
import { useEffect, useRef, useState } from 'react';

let loader = null;
let authFailed = false;
const authListeners = new Set();

// Carga el script de Google Maps una sola vez para toda la página.
function loadGoogleMaps(apiKey) {
  if (globalThis.google?.maps?.Map) return Promise.resolve(globalThis.google.maps);
  if (loader) return loader;
  loader = new Promise((resolve, reject) => {
    const callback = '__monuGoogleMapsListo';
    globalThis[callback] = () => resolve(globalThis.google.maps);
    // Google llama a esta función cuando la clave es inválida o no está autorizada.
    globalThis.gm_authFailure = () => {
      authFailed = true;
      authListeners.forEach((listener) => listener());
    };
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&loading=async&callback=${callback}&language=es&region=AR`;
    script.async = true;
    script.onerror = () => { loader = null; script.remove(); reject(new Error('No se pudo cargar Google Maps')); };
    document.head.appendChild(script);
  });
  return loader;
}

export default function GoogleLocationMap({ apiKey, center, location, onChange, disabled, onUnavailable }) {
  const element = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const [ready, setReady] = useState(false);
  const latest = useRef({ onChange, disabled });
  latest.current = { onChange, disabled };

  // Crea el mapa al montar; un clic fija el punto de entrega.
  useEffect(() => {
    let cancelled = false;
    let clickListener = null;
    const fail = () => { if (!cancelled) onUnavailable(); };
    if (authFailed) { fail(); return undefined; }
    authListeners.add(fail);
    loadGoogleMaps(apiKey).then((maps) => {
      if (cancelled || !element.current) return;
      map.current = new maps.Map(element.current, {
        center: { lat: center[0], lng: center[1] },
        zoom: 15,
        clickableIcons: false,
        streetViewControl: false,
        mapTypeControl: false,
        fullscreenControl: false,
        gestureHandling: 'greedy',
      });
      clickListener = map.current.addListener('click', (event) => {
        if (latest.current.disabled || !event.latLng) return;
        latest.current.onChange({ lat: event.latLng.lat(), lng: event.latLng.lng() });
      });
      setReady(true);
    }).catch(fail);
    return () => {
      cancelled = true;
      authListeners.delete(fail);
      clickListener?.remove();
      marker.current?.setMap(null);
      marker.current = null;
      map.current = null;
    };
  }, [apiKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refleja el punto elegido (por clic o por "Usar mi ubicación") con un marcador.
  useEffect(() => {
    const maps = globalThis.google?.maps;
    if (!map.current || !maps) return;
    const hasLocation = Number.isFinite(location?.lat) && Number.isFinite(location?.lng);
    if (!hasLocation) { marker.current?.setMap(null); marker.current = null; return; }
    const position = { lat: location.lat, lng: location.lng };
    if (marker.current) marker.current.setPosition(position);
    else marker.current = new maps.Marker({ map: map.current, position, title: 'Punto de entrega' });
    if (!map.current.getBounds()?.contains(position)) map.current.panTo(position);
  }, [ready, location?.lat, location?.lng]);

  return <div
    ref={element}
    role="region"
    aria-label="Mapa para seleccionar la ubicación de entrega"
    className="h-64 w-full overflow-hidden rounded-xl border border-monu-green/30 bg-monu-cream"
  />;
}
