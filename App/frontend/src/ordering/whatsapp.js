// Integración del carrito con WhatsApp: arma el cuerpo del borrador de pedido y lo
// registra en la API, que devuelve el mensaje y el enlace para enviarlo por WhatsApp.
import { UserFacingError } from '../shared/api/userErrors';
import { apiFetch } from '../shared/api/http';

// Normaliza un teléfono argentino al formato internacional de WhatsApp (549 + 10 dígitos); '' si es inválido.
function normalizeWhatsAppPhone(phone) {
  if (!/^[+0-9()\s.-]+$/.test(phone)) return '';
  let number = phone.replace(/\D/g, '');
  if (/^54(?:9)?[1-9][0-9]{9}$/.test(number)) number = number.slice(-10);
  if (/^0[1-9][0-9]{9}$/.test(number)) number = number.slice(1);
  return /^[1-9][0-9]{9}$/.test(number) ? `549${number}` : '';
}

// Convierte el carrito y los datos del checkout al cuerpo esperado por /api/whatsapp/borradores.
export function buildWhatsAppDraftPayload({
  cart, delivery, payment, address, number, zone, contact, deliveryLocation, meetingPointId,
  reference = '',
}) {
  return {
    tipo_entrega: delivery,
    metodo_pago: payment,
    contacto: contact ? {
      nombre: contact.nombre.trim(),
      apellido: contact.apellido.trim(),
      telefono: normalizeWhatsAppPhone(contact.telefono),
    } : null,
    direccion_nueva: delivery === 'DELIVERY'
      ? {
          calle: address.trim(),
          numero: number.trim(),
          localidad: zone,
          ...(deliveryLocation?.lat != null && deliveryLocation?.lng != null
            ? { lat: deliveryLocation.lat, lng: deliveryLocation.lng } : {}),
          ...(meetingPointId ? { punto_encuentro_id: meetingPointId } : {}),
          // Entrecalles del punto marcado: el repartidor y el local las ven como referencia.
          ...(reference.trim() ? { referencia: reference.trim().slice(0, 300) } : {}),
        }
      : null,
    items: cart.map((item) => ({
      producto_id: item.productId || Number(String(item.id).split('-')[0]),
      cantidad: item.quantity,
      variante: item.variant || null,
      aclaraciones: item.notes || null,
      ...((item.extras || []).length ? { extras: item.extras.map(({ ingrediente_id, cantidad }) => ({ ingrediente_id, cantidad })) } : {}),
    })),
  };
}

// Valida la cobertura con los polígonos vigentes en la API y obtiene una propuesta de encuentro.
export async function validateDeliveryLocation({ lat, lng, punto_encuentro_id }) {
  const result = await apiFetch('/api/pedidos/validar-ubicacion', {
    method: 'POST',
    body: JSON.stringify({
      lat,
      lng,
      ...(punto_encuentro_id ? { punto_encuentro_id } : {}),
    }),
  });
  if (typeof result?.cubierta !== 'boolean'
    || (result.cubierta && (!Number.isInteger(result.zona?.id) || !result.zona.nombre))
    || (!result.cubierta && result.punto_encuentro
      && (!Number.isInteger(result.punto_encuentro.id)
        || !Number.isFinite(result.punto_encuentro.lat)
        || !Number.isFinite(result.punto_encuentro.lng)))) {
    throw new UserFacingError('La respuesta de cobertura no es válida. Intentá nuevamente.');
  }
  return result;
}

// Registra el borrador y valida que la respuesta traiga referencia, mensaje y vencimiento.
export async function createWhatsAppDraft(payload) {
  const result = await apiFetch('/api/whatsapp/borradores', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (typeof result?.referencia !== 'string' || !result.referencia.trim() || typeof result.mensaje !== 'string' || !result.mensaje.trim() || !Number.isFinite(Date.parse(result.expira_en))) {
    throw new UserFacingError('No se pudo confirmar el mensaje preparado. Volvé a preparar el pedido.');
  }
  return result;
}
