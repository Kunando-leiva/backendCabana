import mongoose from 'mongoose';
import Reserva from '../models/Reserva.js';

const ZONA_HORARIA = 'America/Argentina/Buenos_Aires';

const fechaClaveArgentina = (valor) => {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(valor));
  const obtener = (tipo) => partes.find((parte) => parte.type === tipo)?.value;
  return `${obtener('year')}-${obtener('month')}-${obtener('day')}`;
};

// Itera claves YYYY-MM-DD como fechas de calendario, sin mezclar la zona
// horaria del servidor ni convertir los días locales a instantes UTC.
const sumarDia = (fechaISO) => {
  const [anio, mes, dia] = fechaISO.split('-').map(Number);
  const fecha = new Date(Date.UTC(anio, mes - 1, dia + 1));
  return fecha.toISOString().slice(0, 10);
};

// Devuelve fechas bloqueadas según la modalidad solicitada.
// Alojamiento: noches [check-in, check-out).
// Alquiler diario: bloquea el día completo, incluso check-in/check-out
// de un alojamiento, porque las modalidades no se combinan en una fecha.
export const getFechasOcupadasSeguras = async (req, res) => {
  try {
    const { cabanaId, tipoReserva = 'noche' } = req.query;
    if (!['dia', 'noche'].includes(tipoReserva)) {
      return res.status(400).json({ success: false, error: 'Tipo de reserva inválido' });
    }

    const filtro = { estado: { $in: ['pendiente', 'confirmada'] } };
    if (cabanaId) {
      if (!mongoose.Types.ObjectId.isValid(cabanaId)) {
        return res.status(400).json({ success: false, error: 'ID de cabaña inválido' });
      }
      filtro.cabana = cabanaId;
    }

    const reservas = await Reserva.find(filtro)
      .select('fechaInicio fechaFin tipoReserva')
      .lean();

    const fechas = new Set();

    for (const reserva of reservas) {
      const inicio = new Date(reserva.fechaInicio);
      const fin = new Date(reserva.fechaFin);
      if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime()) || inicio > fin) continue;

      const fechaInicio = fechaClaveArgentina(inicio);
      const fechaFin = fechaClaveArgentina(fin);

      if (reserva.tipoReserva === 'dia') {
        fechas.add(fechaInicio);
        continue;
      }

      // Se itera sobre las claves de calendario de Argentina, no sobre
      // getUTCDate()/toISOString() del instante almacenado.
      const incluirCheckout = tipoReserva === 'dia';
      for (let cursor = fechaInicio;
        incluirCheckout ? cursor <= fechaFin : cursor < fechaFin;
        cursor = sumarDia(cursor)) {
        fechas.add(cursor);
      }
    }

    return res.status(200).json({ success: true, fechas: Array.from(fechas).sort() });
  } catch (error) {
    console.error('Error consultando disponibilidad:', error);
    return res.status(500).json({ success: false, error: 'No se pudo verificar la disponibilidad' });
  }
};
