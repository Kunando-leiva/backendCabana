import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Reserva from '../models/Reserva.js';
import Cabana from '../models/Cabana.js';
import { crearFechaArgentina, generarResumenPrecio } from '../utils/precioCabana.js';

const esFechaISOValida = (valor) => {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const fecha = new Date(`${valor}T00:00:00.000Z`);
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
};

export const crearSolicitudReserva = async (req, res) => {
  const { cabanaId, fechaInicio, fechaFin, huesped } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(cabanaId || '')) {
    return res.status(400).json({ success: false, error: 'La cabaña seleccionada no es válida.' });
  }
  if (!esFechaISOValida(fechaInicio) || !esFechaISOValida(fechaFin) || fechaInicio >= fechaFin) {
    return res.status(400).json({ success: false, error: 'Selecciona un rango de fechas válido.' });
  }

  const nombre = String(huesped?.nombre || '').trim();
  const dni = String(huesped?.dni || '').replace(/\D/g, '');
  const email = String(huesped?.email || '').trim().toLowerCase();
  const telefono = String(huesped?.telefono || '').trim();

  if (nombre.length < 3 || nombre.length > 100) {
    return res.status(400).json({ success: false, error: 'Ingresa tu nombre completo.' });
  }
  if (!/^\d{7,8}$/.test(dni)) {
    return res.status(400).json({ success: false, error: 'El DNI debe tener 7 u 8 números.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, error: 'Ingresa un email válido.' });
  }
  if (telefono.length < 8 || telefono.length > 30) {
    return res.status(400).json({ success: false, error: 'Ingresa un teléfono válido.' });
  }

  const hoyArgentina = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (fechaInicio < hoyArgentina) {
    return res.status(400).json({ success: false, error: 'No se pueden solicitar fechas pasadas.' });
  }

  const token = randomUUID();
  const ahora = new Date();
  const vencimientoLock = new Date(ahora.getTime() + 30000);
  let lockAdquirido = false;

  try {
    // Bloqueo atómico por cabaña: evita que dos solicitudes simultáneas
    // superen ambas la comprobación de disponibilidad.
    const cabana = await Cabana.findOneAndUpdate(
      {
        _id: cabanaId,
        $or: [
          { reservaLockUntil: { $exists: false } },
          { reservaLockUntil: null },
          { reservaLockUntil: { $lt: ahora } }
        ]
      },
      { $set: { reservaLockToken: token, reservaLockUntil: vencimientoLock } },
      { new: true }
    );

    if (!cabana) {
      const existeCabana = await Cabana.exists({ _id: cabanaId });
      if (!existeCabana) {
        return res.status(404).json({ success: false, error: 'La cabaña seleccionada ya no existe.' });
      }
      return res.status(409).json({
        success: false,
        error: 'Estamos procesando otra solicitud para esta cabaña. Espera unos segundos e intenta nuevamente.'
      });
    }
    lockAdquirido = true;

    const inicio = new Date(`${fechaInicio}T15:00:00.000Z`);
    const fin = new Date(`${fechaFin}T13:00:00.000Z`);

    const conflicto = await Reserva.findOne({
      cabana: cabanaId,
      estado: { $in: ['pendiente', 'confirmada'] },
      fechaInicio: { $lt: fin },
      fechaFin: { $gt: inicio }
    }).select('_id fechaInicio fechaFin');

    if (conflicto) {
      return res.status(409).json({
        success: false,
        error: 'La cabaña ya tiene una reserva o solicitud para esas fechas. Selecciona otras fechas.'
      });
    }

    const resumen = generarResumenPrecio(
      crearFechaArgentina(fechaInicio),
      crearFechaArgentina(fechaFin)
    );

    if (!resumen.totalNoches || resumen.precioTotal <= 0) {
      return res.status(400).json({ success: false, error: 'No se pudo calcular un precio válido para esas fechas.' });
    }

    const partesNombre = nombre.split(/\s+/);
    const apellido = partesNombre.length > 1 ? partesNombre.slice(1).join(' ') : '';

    const reserva = await Reserva.create({
      cabana: cabanaId,
      dni,
      fechaInicio: inicio,
      fechaFin: fin,
      precioTotal: resumen.precioTotal,
      estado: 'pendiente',
      origen: 'web',
      huesped: {
        nombre: partesNombre[0],
        apellido,
        dni,
        email,
        telefono,
        direccion: String(huesped?.direccion || '').trim(),
        ciudad: String(huesped?.ciudad || '').trim(),
        comentarios: String(huesped?.comentarios || '').trim().slice(0, 500)
      }
    });

    await Cabana.updateOne(
      { _id: cabanaId },
      {
        $push: {
          fechasReservadas: {
            fechaInicio: inicio,
            fechaFin: fin,
            reservaId: reserva._id
          }
        }
      }
    );

    return res.status(201).json({
      success: true,
      message: 'Solicitud registrada correctamente. El equipo de Complejo Los Alerces se pondrá en contacto para confirmar.',
      data: {
        _id: reserva._id,
        estado: reserva.estado,
        fechaInicio,
        fechaFin,
        precioTotal: resumen.precioTotal,
        precioTotalFormateado: resumen.precioTotalFormateado,
        totalNoches: resumen.totalNoches,
        desglose: resumen.desgloseCompleto,
        cuentaPorTipo: resumen.desglosePorTipo,
        cabana: { _id: cabana._id, nombre: cabana.nombre }
      }
    });
  } catch (error) {
    console.error('Error creando solicitud pública de reserva:', error);
    return res.status(500).json({
      success: false,
      error: 'No pudimos registrar la solicitud. No se realizó ninguna confirmación; intenta nuevamente.'
    });
  } finally {
    if (lockAdquirido) {
      await Cabana.updateOne(
        { _id: cabanaId, reservaLockToken: token },
        { $unset: { reservaLockToken: 1, reservaLockUntil: 1 } }
      ).catch((error) => console.error('No se pudo liberar el bloqueo de reserva:', error));
    }
  }
};
