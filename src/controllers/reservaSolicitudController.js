import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Reserva from '../models/Reserva.js';
import Cabana from '../models/Cabana.js';
import { crearFechaArgentina, generarResumenPrecio } from '../utils/precioCabana.js';

const esFechaISOValida = (valor) => {
  if (typeof valor !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(valor)) return false;
  const fecha = new Date(`${valor}T00:00:00.000Z`);
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
};

const sumarDiaISO = (fecha) => {
  const date = new Date(`${fecha}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

const fechaArgentina = (fecha, hora = '00:00') => new Date(`${fecha}T${hora}:00.000-03:00`);
const fechaDeReserva = (valor) => {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(valor));
  const obtener = (tipo) => partes.find((parte) => parte.type === tipo)?.value;
  return `${obtener('year')}-${obtener('month')}-${obtener('day')}`;
};

export const crearSolicitudReserva = async (req, res) => {
  const {
    cabanaId, fechaInicio, fechaFin, huesped,
    tipoReserva = 'noche'
  } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(cabanaId || '')) {
    return res.status(400).json({ success: false, error: 'La cabaña seleccionada no es válida.' });
  }
  if (!['dia', 'noche'].includes(tipoReserva)) {
    return res.status(400).json({ success: false, error: 'El tipo de reserva seleccionado no es válido.' });
  }
  if (!esFechaISOValida(fechaInicio) || !esFechaISOValida(fechaFin)) {
    return res.status(400).json({ success: false, error: 'Selecciona una fecha válida.' });
  }
  if (tipoReserva === 'noche' && fechaInicio >= fechaFin) {
    return res.status(400).json({ success: false, error: 'La fecha de salida debe ser posterior al ingreso.' });
  }
  if (tipoReserva === 'dia' && fechaInicio !== fechaFin) {
    return res.status(400).json({ success: false, error: 'El alquiler por día debe corresponder a una sola fecha.' });
  }

  const nombre = String(huesped?.nombre || '').trim();
  const dni = String(huesped?.dni || '').replace(/\\D/g, '');
  const email = String(huesped?.email || '').trim().toLowerCase();
  const telefono = String(huesped?.telefono || '').trim();

  if (nombre.length < 3 || nombre.length > 100) {
    return res.status(400).json({ success: false, error: 'Ingresa tu nombre completo.' });
  }
  if (!/^\\d{7,8}$/.test(dni)) {
    return res.status(400).json({ success: false, error: 'El DNI debe tener 7 u 8 números.' });
  }
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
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

    let inicio;
    let fin;
    let precioTotal;
    let resumen = null;
    let horaInicio = null;
    let horaFin = null;

    if (tipoReserva === 'dia') {
      const config = cabana.alquilerDiurno || {};
      if (!config.habilitado || !Number.isFinite(Number(config.precio)) || Number(config.precio) <= 0) {
        return res.status(400).json({ success: false, error: 'Esta cabaña no tiene habilitado el alquiler por día.' });
      }
      horaInicio = config.horaInicio || '10:00';
      horaFin = config.horaFin || '20:00';
      if (!/^([01]\\d|2[0-3]):[0-5]\\d$/.test(horaInicio) ||
          !/^([01]\\d|2[0-3]):[0-5]\\d$/.test(horaFin) || horaInicio >= horaFin) {
        return res.status(500).json({ success: false, error: 'La configuración horaria de esta cabaña no es válida.' });
      }
      inicio = fechaArgentina(fechaInicio, horaInicio);
      fin = fechaArgentina(fechaInicio, horaFin);
      precioTotal = Number(config.precio);
    } else {
      inicio = fechaArgentina(fechaInicio, '12:00');
      fin = fechaArgentina(fechaFin, '10:00');
      resumen = generarResumenPrecio(crearFechaArgentina(fechaInicio), crearFechaArgentina(fechaFin));
      if (!resumen.totalNoches || resumen.precioTotal <= 0) {
        return res.status(400).json({ success: false, error: 'No se pudo calcular un precio válido para esas fechas.' });
      }
      precioTotal = resumen.precioTotal;
    }

    // Se comparan fechas de calendario para impedir mezclar alquiler diurno
    // y alojamiento en cualquier parte del mismo día. Entre alojamientos
    // se conserva el solapamiento horario histórico.
    const reservasActivas = await Reserva.find({
      cabana: cabanaId,
      estado: { $in: ['pendiente', 'confirmada'] }
    }).select('_id fechaInicio fechaFin tipoReserva');

    const conflicto = reservasActivas.find((reservaExistente) => {
      const inicioExistente = fechaDeReserva(reservaExistente.fechaInicio);
      const finExistente = fechaDeReserva(reservaExistente.fechaFin);
      if (tipoReserva === 'dia') {
        return reservaExistente.tipoReserva === 'dia'
          ? fechaInicio === inicioExistente
          : fechaInicio >= inicioExistente && fechaInicio <= finExistente;
      }
      if (reservaExistente.tipoReserva === 'dia') {
        return inicioExistente >= fechaInicio && inicioExistente <= fechaFin;
      }
      return new Date(reservaExistente.fechaInicio) < fin &&
        new Date(reservaExistente.fechaFin) > inicio;
    });

    if (conflicto) {
      return res.status(409).json({
        success: false,
        error: 'La cabaña ya tiene una reserva o solicitud que ocupa esa fecha. Selecciona otro día o rango.'
      });
    }

    const partesNombre = nombre.split(/\\s+/);
    const apellido = partesNombre.length > 1 ? partesNombre.slice(1).join(' ') : '';

    const reserva = await Reserva.create({
      cabana: cabanaId,
      dni,
      fechaInicio: inicio,
      fechaFin: fin,
      tipoReserva,
      horaInicio,
      horaFin,
      precioTotal,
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
      { $push: { fechasReservadas: { fechaInicio: inicio, fechaFin: fin, reservaId: reserva._id } } }
    );

    return res.status(201).json({
      success: true,
      message: 'Solicitud registrada correctamente. El equipo de Complejo Los Alerces se pondrá en contacto para confirmar.',
      data: {
        _id: reserva._id,
        estado: reserva.estado,
        tipoReserva,
        fechaInicio,
        fechaFin,
        horaInicio,
        horaFin,
        precioTotal,
        precioTotalFormateado: new Intl.NumberFormat('es-AR', {
          style: 'currency', currency: 'ARS', maximumFractionDigits: 0
        }).format(precioTotal),
        totalNoches: resumen?.totalNoches || 0,
        desglose: resumen?.desgloseCompleto || [],
        cuentaPorTipo: resumen?.desglosePorTipo || [],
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
