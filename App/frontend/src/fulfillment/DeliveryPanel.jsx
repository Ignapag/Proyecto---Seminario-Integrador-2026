// Panel de reparto (delivery): lista los viajes asignados al repartidor con sus
// envíos y permite salir a repartir, marcar entregas o registrar problemas.
// Se actualiza solo cada 8 s y toda acción física queda registrada en la API.
import { UserFacingError, userErrorMessage } from '../shared/api/userErrors.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Banknote, Bike, CheckCircle2, LocateFixed, LogOut, MapPin, Navigation, Phone, RefreshCw, Store, TriangleAlert } from 'lucide-react';
import { can, canVisit } from '../auth/permissions';
import { useAuth } from '../auth/AuthContext';
import { useData } from '../shared/store/DataContext';
import { apiFetch } from '../shared/api/http';
import { createOrderCommands, createPaymentAttempt } from './orderCommands';
import { isShipmentPaid, knownLabel, money } from './orderModel';
import { buttonClass, Reason, DataError } from './operationUi';
import OrderDetail from './OrderDetail';
import WhatsAppAttentionNotice from './WhatsAppAttentionNotice';

// Comandos HTTP de pedidos y reparto compartidos por todo el panel.
const commands = createOrderCommands(apiFetch);

/** Pantalla principal de reparto para repartidores y personal con permiso de delivery. */
export default function DeliveryPanel() {
  const { user, logout, refreshSession } = useAuth();
  const { runOrderMutation, state } = useData();
  // Viajes cargados, estado de operación en curso, errores, avisos y pedido abierto en detalle.
  const [trips, setTrips] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [selected, setSelected] = useState(null);
  // `lock` impide operaciones simultáneas y `generation` descarta cargas viejas.
  const lock = useRef(false);
  const generation = useRef(0);
  // Si la API niega el acceso, limpia los datos visibles y revalida la sesión.
  const withdrawForbidden = useCallback((failure) => {
    if (![401, 403].includes(failure.status)) return;
    setTrips(null);
    setSelected(null);
    setFeedback('');
    void refreshSession?.();
  }, [refreshSession]);
  // Carga los viajes activos y el detalle de cada uno (con sus envíos), validando la respuesta.
  const load = useCallback(async (signal) => {
    const ticket = ++generation.current;
    try {
      const list = await commands.trips(signal);
      if (!Array.isArray(list) || !list.every((trip) => Number.isSafeInteger(trip?.id) && trip.id > 0)) throw new UserFacingError('No pudimos cargar los viajes. Intentá nuevamente.');
      const details = await Promise.all(list.map((trip) => commands.trip(trip.id, signal)));
      if (!details.every((trip, index) => trip?.id === list[index].id && Array.isArray(trip.envios))) throw new UserFacingError('No pudimos cargar los viajes. Intentá nuevamente.');
      if (!signal?.aborted && ticket === generation.current) { setTrips(details); setError(''); }
    } catch (failure) {
      if (!signal?.aborted && ticket === generation.current) withdrawForbidden(failure);
      throw failure;
    }
  }, [withdrawForbidden]);
  // Sondeo de viajes: al montar, cada 8 s y al volver a la pestaña (si no hay una acción en curso).
  useEffect(() => {
    const controller = new AbortController();
    const update = () => {
      if (document.hidden || lock.current) return;
      void load(controller.signal).catch((failure) => { if (!controller.signal.aborted) setError(userErrorMessage(failure, 'No pudimos actualizar los viajes. Se conserva la última información. Intentá nuevamente.')); });
    };
    update();
    const timer = setInterval(update, 8000);
    document.addEventListener('visibilitychange', update);
    return () => { generation.current += 1; controller.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [load]);
  // Actualización manual de viajes desde el botón.
  const refresh = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await load(); } catch (failure) { setError(userErrorMessage(failure, 'No pudimos actualizar los viajes. Intentá nuevamente.')); }
    finally { lock.current = false; setBusy(false); }
  };
  // Ejecuta una acción de reparto como mutación de pedidos, valida el acuse con `accepts`
  // y recarga los viajes; si falla, pide revisar el viaje antes de reintentar.
  const run = async (operation, accepts, successMessage = 'Operación de reparto registrada.') => {
    if (lock.current) return;
    lock.current = true;
    generation.current += 1;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const result = await runOrderMutation(async () => {
        const result = await operation();
        if (!accepts(result)) throw new UserFacingError('No pudimos confirmar la acción de reparto. Actualizá y revisá el viaje antes de reintentar.');
        return result;
      });
      setFeedback(typeof successMessage === 'function' ? successMessage(result) : successMessage);
      try { await load(); } catch (failure) { setError(`La operación se registró, pero falta actualizar los viajes. ${userErrorMessage(failure, 'Intentá actualizar nuevamente.')}`); }
    } catch (failure) { withdrawForbidden(failure); setError(`${userErrorMessage(failure, 'No pudimos confirmar la acción de reparto.')} Actualizá y revisá el viaje antes de reintentar.`); }
    finally { lock.current = false; setBusy(false); }
  };
  // Captura la ubicación solo después de una acción explícita del repartidor.
  const updateLocation = async () => {
    if (lock.current) return;
    if (!navigator.geolocation) { setError('Este dispositivo no permite compartir la ubicación.'); return; }
    lock.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const position = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          resolve,
          () => reject(new UserFacingError('No pudimos obtener la ubicación. Revisá el permiso del navegador e intentá nuevamente.')),
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
        );
      });
      const result = await commands.location({
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      });
      if (result?.actualizado !== true) throw new UserFacingError('No pudimos confirmar la ubicación operativa.');
      setFeedback('Ubicación operativa actualizada.');
    } catch (failure) {
      setError(userErrorMessage(failure, 'No pudimos actualizar la ubicación operativa.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const runPlanning = () => run(
    () => commands.planification(),
    (result) => Array.isArray(result?.viajes) && Array.isArray(result?.sin_asignar)
      && Number.isSafeInteger(result.pedidos_evaluados),
    (result) => `Planificación completada: ${result.pedidos_evaluados - result.sin_asignar.length} pedidos asignados; ${result.sin_asignar.length} en espera.`,
  );
  const rider = user?.backendRole === 'REPARTIDOR';
  const pendingCount = (trips || []).reduce((total, trip) => total + trip.envios.filter((shipment) => shipment.estado !== 'ENTREGADO').length, 0);
  return <main className="mx-auto min-h-screen max-w-3xl space-y-5 bg-monu-cream p-4 text-monu-text sm:p-6">
    {/* Aviso de conversaciones de WhatsApp que requieren atención del personal */}
    <WhatsAppAttentionNotice />
    {/* Encabezado: saludo, resumen del trabajo pendiente y accesos secundarios */}
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-heading text-3xl font-extrabold text-monu-dark">Reparto</h1>
        <p className="text-sm text-monu-text/80">{user?.name ? `Hola, ${user.name}. ` : ''}{trips ? pendingCount === 0 ? 'No tenés entregas pendientes.' : `${pendingCount} ${pendingCount === 1 ? 'entrega pendiente' : 'entregas pendientes'}.` : 'Viajes y envíos asignados en el sistema.'}</p>
      </div>
      <nav aria-label="Cuenta" className="flex flex-wrap gap-2">
        {canVisit(user, '/dashboard/orders') && <Link to="/dashboard/orders" className={`${buttonClass} inline-flex items-center gap-2 bg-white`}><ArrowLeft aria-hidden="true" className="size-4" />Volver a pedidos</Link>}
        <button type="button" onClick={() => { void logout(); }} className={`${buttonClass} inline-flex items-center gap-2 bg-white`}><LogOut aria-hidden="true" className="size-4" />Cerrar sesión</button>
      </nav>
    </header>
    {/* Acciones generales: actualizar, planificar (personal) y compartir ubicación (repartidor) */}
    <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 sm:flex sm:flex-wrap">
      <button type="button" disabled={busy} onClick={() => { void refresh(); }} className={`${buttonClass} inline-flex items-center justify-center gap-2 bg-white`}><RefreshCw aria-hidden="true" className={`size-4 ${busy ? 'animate-spin motion-reduce:animate-none' : ''}`} />{busy ? 'Procesando...' : 'Actualizar viajes'}</button>
      {rider && <button type="button" disabled={busy} onClick={() => { void updateLocation(); }} className={`${buttonClass} inline-flex items-center justify-center gap-2 bg-white`}><LocateFixed aria-hidden="true" className="size-4" />{busy ? 'Actualizando...' : 'Actualizar mi ubicación'}</button>}
      {can(user, 'delivery.planificar') && <button type="button" disabled={busy} onClick={runPlanning} className={`${buttonClass} inline-flex items-center justify-center gap-2 border-monu-green bg-monu-green text-white hover:bg-monu-dark`}>Asignar pedidos listos</button>}
    </div>
    {rider && <p className="text-xs text-monu-text/70">La lista se actualiza sola. Compartí tu ubicación al salir y al volver al local para recibir los pedidos más cercanos.</p>}
    <DataError message={error || state.ordersError} />
    {feedback && <p role="status" className="flex items-center gap-2 rounded-xl border border-monu-green/20 bg-white px-3 py-2 text-sm font-bold text-monu-green"><CheckCircle2 aria-hidden="true" className="size-5 shrink-0" />{feedback}</p>}
    {!trips && !error && <TripsLoading />}
    {trips?.length === 0 && <EmptyTrips rider={rider} />}
    {/* Un bloque por viaje con sus envíos */}
    {trips?.map((trip) => <TripCard key={trip.id} trip={trip} user={user} run={run} busy={busy} onDetail={can(user, 'pedidos.ver') ? setSelected : null} />)}
    {/* Detalle del pedido (correcciones) abierto desde un envío */}
    {selected && <OrderDetail key={selected} id={selected} onClose={({ changed }) => { setSelected(null); if (changed) void refresh(); }} />}
  </main>;
}

// Hora corta (HH:MM) para el encabezado de un viaje.
const shortTime = (value) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : null;

/** Etiqueta compacta de estado. */
function Pill({ className, children }) {
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${className}`}>{children}</span>;
}

/** Esqueleto estable mientras llega la primera lista de viajes. */
function TripsLoading() {
  return <div aria-busy="true" className="space-y-4">
    <p role="status" className="sr-only">Consultando viajes asignados...</p>
    {[0, 1].map((key) => <div key={key} aria-hidden="true" className="animate-pulse space-y-3 rounded-2xl border border-monu-green/10 bg-white p-5 motion-reduce:animate-none">
      <div className="h-5 w-40 rounded bg-monu-cream" />
      <div className="h-4 w-64 max-w-full rounded bg-monu-cream" />
      <div className="h-24 rounded-xl bg-monu-cream/70" />
    </div>)}
  </div>;
}

/** Estado vacío: explica qué va a pasar en vez de dejar la pantalla en blanco. */
function EmptyTrips({ rider }) {
  return <section className="space-y-3 rounded-2xl border border-dashed border-monu-green/30 bg-white/70 p-8 text-center">
    <Bike aria-hidden="true" className="mx-auto size-10 text-monu-green" />
    <h2 className="text-lg font-extrabold text-monu-dark">{rider ? 'No tenés viajes asignados' : 'No hay viajes activos asignados.'}</h2>
    <p className="mx-auto max-w-sm text-sm text-monu-text/80">{rider
      ? 'Cuando el sistema te asigne un pedido va a aparecer acá automáticamente. Mantené tu ubicación actualizada para recibir los más cercanos.'
      : 'Los viajes aparecen acá cuando se asignan pedidos listos para reparto.'}</p>
  </section>;
}

/** Un viaje: estado, horarios, salida y sus envíos en orden. */
function TripCard({ trip, user, run, busy, onDetail }) {
  const planned = trip.estado === 'PLANIFICADO';
  const created = shortTime(trip.creado_en);
  const departed = shortTime(trip.salida_en);
  const count = trip.envios.length;
  return <section aria-labelledby={`trip-${trip.id}`} className="overflow-hidden rounded-2xl border border-monu-green/15 bg-white shadow-monu">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-monu-green/10 bg-monu-bone px-4 py-3 sm:px-5">
      <div className="min-w-0">
        <h2 id={`trip-${trip.id}`} className="text-lg font-extrabold text-monu-dark">Viaje de {trip.repartidor_nombre}</h2>
        <p className="text-xs text-monu-text/70">{count} {count === 1 ? 'pedido' : 'pedidos'}{created ? ` · Asignado ${created}` : ''}{departed ? ` · Salió ${departed}` : ''}</p>
      </div>
      {planned
        ? <Pill className="bg-monu-yellow/30 text-monu-burnt"><Store aria-hidden="true" className="size-3.5" />Todavía en el local</Pill>
        : <Pill className="bg-monu-green text-white"><Bike aria-hidden="true" className="size-3.5" />En ruta</Pill>}
    </header>
    <div className="space-y-4 p-4 sm:p-5">
      {can(user, 'delivery.operar') && planned && <StartTrip trip={trip} run={run} busy={busy} />}
      {trip.envios.map((shipment) => <Shipment key={`${shipment.id}:${shipment.estado}`} trip={trip} shipment={shipment} run={run} busy={busy || !can(user, 'delivery.operar')} canCollect={can(user, 'pagos.registrar') && can(user, 'pagos.conciliar')} onDetail={onDetail ? () => onDetail(shipment.pedido_id) : null} />)}
    </div>
  </section>;
}

/** Botón para iniciar un viaje planificado: pasa sus pedidos a "en camino". */
function StartTrip({ trip, run, busy }) {
  return <button type="button" disabled={busy} onClick={() => { if (!busy) void run(() => commands.startTrip(trip.id), (result) => result?.viaje_id === trip.id && Array.isArray(result.pedidos_en_camino)); }} className={`${buttonClass} inline-flex w-full items-center justify-center gap-2 border-monu-green bg-monu-green text-base text-white hover:bg-monu-dark min-h-12`}><Bike aria-hidden="true" className="size-5" />Salir a repartir</button>;
}

/**
 * Tarjeta de un envío: datos del cliente, dirección (con enlace a Google Maps),
 * saldo a cobrar y acciones de entrega o de problema mientras el viaje está en ruta.
 */
function Shipment({ shipment, trip, run, busy, onDetail, canCollect }) {
  // Nota del problema de entrega y datos derivados del envío (dirección, teléfono, si está en ruta).
  const [reason, setReason] = useState('');
  const address = shipment.punto_encuentro_nombre
    ? ['Punto de encuentro: ' + shipment.punto_encuentro_nombre, shipment.referencia, shipment.zona_nombre].filter(Boolean).join(', ')
    : [shipment.calle, shipment.altura, shipment.piso_depto, shipment.zona_nombre].filter(Boolean).join(', ');
  const phone = shipment.telefono_cliente?.replace(/[^+\d]/g, '');
  const onRoad = trip.estado === 'EN_RUTA' && Boolean(trip.salida_en) && shipment.estado === 'EN_CAMINO';
  const paid = isShipmentPaid(shipment);
  // Un acuse válido debe corresponder a este envío y a su pedido.
  const accepts = (result) => result?.envio_id === shipment.id && result.pedido_id === shipment.pedido_id;
  const delivered = shipment.estado === 'ENTREGADO';
  const statusTone = { ASIGNADO: 'bg-monu-cream text-monu-dark', EN_CAMINO: 'bg-monu-green/15 text-monu-dark', FALLIDO: 'bg-red-100 text-red-900', ENTREGADO: 'bg-monu-green text-white' }[shipment.estado] || 'bg-monu-cream text-monu-dark';
  const statusLabel = knownLabel({ ASIGNADO: 'Asignado', EN_CAMINO: 'En camino', FALLIDO: 'Entrega con problema: coordinar regreso', ENTREGADO: 'Entregado' }, shipment.estado);
  return <article className={`space-y-3 rounded-xl border p-4 ${delivered ? 'border-monu-green/10 bg-monu-bone/60' : 'border-monu-green/20 bg-monu-bone'}`}>
    {/* Pedido, cliente y estado */}
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="text-lg font-extrabold text-monu-dark">Pedido #{shipment.numero}</h3>
        <p className="font-bold">{shipment.cliente_nombre}</p>
      </div>
      <Pill className={statusTone}>{shipment.estado === 'FALLIDO' && <TriangleAlert aria-hidden="true" className="size-3.5" />}{delivered && <CheckCircle2 aria-hidden="true" className="size-3.5" />}{statusLabel}</Pill>
    </div>
    {/* Destino: lo primero que el repartidor necesita leer */}
    <div className="space-y-1 rounded-lg border border-monu-green/10 bg-white p-3">
      <p className="flex gap-2 break-words font-bold text-monu-dark"><MapPin aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-monu-green" />{address || 'Dirección no disponible: consultá con el local.'}</p>
      {shipment.referencia && <p className="break-words pl-7 text-sm">Referencia: {shipment.referencia}</p>}
    </div>
    {/* Importe y estado del pago */}
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>Total <strong className="text-monu-dark">{money(shipment.total)}</strong></span>
      {paid ? <Pill className="bg-monu-green/15 text-monu-green"><CheckCircle2 aria-hidden="true" className="size-3.5" />Pagado</Pill>
        : <Pill className="bg-monu-yellow/30 text-monu-burnt">Saldo pendiente: {money(shipment.saldo_pendiente)}</Pill>}
    </div>
    {!paid && <p role="status" className="rounded-lg bg-orange-50 px-3 py-2 text-sm text-orange-900">Registrá el pago completo antes de marcar entregado. {onRoad ? 'Si el cliente paga en efectivo, registralo con «Cobrar en efectivo». Una transferencia la verifica el local.' : canCollect ? 'Abrí el detalle para confirmar el ingreso real.' : 'Coordiná el cobro con el local.'}</p>}
    {/* Contacto y navegación, con destinos táctiles amplios */}
    <div className="grid grid-cols-2 gap-2">
      {phone ? <a href={`tel:${phone}`} className={`${buttonClass} inline-flex items-center justify-center gap-2 bg-white`}><Phone aria-hidden="true" className="size-5" />Llamar al cliente</a>
        : <p className="flex min-h-11 items-center justify-center rounded-xl border border-dashed border-monu-green/20 px-3 text-center text-sm text-monu-text/70">Teléfono no disponible</p>}
      {shipment.calle ? <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`} target="_blank" rel="noopener noreferrer" className={`${buttonClass} inline-flex items-center justify-center gap-2 bg-white`}><Navigation aria-hidden="true" className="size-5" />Ver dirección<span className="sr-only"> (otra pestaña)</span></a> : <span />}
    </div>
    {/* Acciones de la entrega: solo con el envío en camino, la principal a todo el ancho */}
    {onRoad && <div className="space-y-3 border-t border-monu-green/10 pt-3">
      {!paid && <CashCollection shipment={shipment} run={run} busy={busy} accepts={accepts} />}
      <button type="button" disabled={busy || !paid} onClick={() => { if (!busy && paid) void run(() => commands.shipment(shipment.id, 'entregar'), accepts); }} className={`${buttonClass} inline-flex min-h-12 w-full items-center justify-center gap-2 border-monu-dark bg-monu-dark text-base text-white hover:bg-monu-green disabled:cursor-not-allowed disabled:opacity-50`}><CheckCircle2 aria-hidden="true" className="size-5" />Marcar entregado</button>
      <details className="rounded-lg"><summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-bold text-monu-burnt"><TriangleAlert aria-hidden="true" className="size-4" />Problema con la entrega</summary><form className="space-y-2 pt-1" onSubmit={(event) => { event.preventDefault(); if (!busy) void run(() => commands.shipment(shipment.id, 'fallo', { motivo: reason.trim() || 'Problema de entrega registrado por el repartidor.' }), accepts); }}><Reason value={reason} onChange={setReason} disabled={busy} /><button disabled={busy} className={`${buttonClass} w-full bg-white`}>Registrar problema de entrega</button><p className="text-sm">El pedido sigue asignado hasta registrar su regreso al local.</p></form></details>
    </div>}
    {onDetail && <button type="button" onClick={onDetail} disabled={busy} className="min-h-11 w-full rounded-xl text-sm font-bold text-monu-green underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-monu-green disabled:opacity-50">{!paid && canCollect ? 'Ver pedido y cobrar' : 'Detalle y correcciones'}</button>}
  </article>;
}

/**
 * Cobro en efectivo del repartidor en la puerta: pide confirmar el importe recibido y lo
 * registra a su nombre. El UUID del intento se conserva mientras el saldo no cambie, así un
 * reintento tras una respuesta perdida no duplica el cobro. Las transferencias no se cobran acá.
 */
function CashCollection({ shipment, run, busy, accepts }) {
  const [confirming, setConfirming] = useState(false);
  const attempt = useRef(null);
  const trigger = useRef(null);
  const amount = shipment.saldo_pendiente;
  const titleId = `cobro-efectivo-${shipment.id}`;
  // Lleva el foco a la confirmación al abrirla, para seguir con teclado o lector de pantalla.
  const focusOnOpen = useCallback((node) => { node?.focus(); }, []);
  // Cierra la confirmación y devuelve el foco al botón que la abrió.
  const cancel = () => {
    setConfirming(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  // Registra el cobro del saldo visto; un saldo distinto genera un intento nuevo.
  const collect = () => {
    if (busy) return;
    if (attempt.current?.body.monto !== amount) attempt.current = createPaymentAttempt({ monto: amount }, 'cobro-efectivo');
    setConfirming(false);
    void run(() => commands.shipment(shipment.id, 'cobro-efectivo', attempt.current.body), accepts);
  };
  if (!confirming) {
    return <button ref={trigger} type="button" disabled={busy} onClick={() => setConfirming(true)} className={`${buttonClass} inline-flex min-h-12 w-full items-center justify-center gap-2 border-monu-green bg-monu-green text-base text-white hover:bg-monu-dark disabled:opacity-50`}><Banknote aria-hidden="true" className="size-5" />Cobrar {money(amount)} en efectivo</button>;
  }
  return <div role="group" aria-labelledby={titleId} className="space-y-2 rounded-lg border border-monu-green/30 bg-white p-3">
    <p id={titleId} className="font-bold text-monu-dark">¿Recibiste {money(amount)} en efectivo del cliente?</p>
    <p className="text-sm">El cobro queda registrado a tu nombre y lo rendís en caja al volver al local.</p>
    <div className="grid grid-cols-2 gap-2">
      <button ref={focusOnOpen} type="button" disabled={busy} onClick={collect} className={`${buttonClass} border-monu-green bg-monu-green text-white hover:bg-monu-dark`}>Sí, registrar cobro</button>
      <button type="button" disabled={busy} onClick={cancel} className={`${buttonClass} bg-white`}>Cancelar</button>
    </div>
  </div>;
}
