import mongoose from 'mongoose';
import Reserva from '../models/Reserva.js';

// Devuelve fechas bloqueadas según la modalidad solicitada.
// Para alojamiento, las noches siguen siendo [check-in, check-out).
// Para alquiler diurno, también se bloquean los días de check-in y check-out
// de cualquier alojamiento: no se combinan modalidades en una misma fecha.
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
    const fechaArgentina = (valor) => {
      const partes = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Argentina/Buenos_Aires',
        year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date(valor));
      const obtener = (tipo) => partes.find((parte) => parte.type === tipo)?.value;
      return `${obtener('year')}-${obtener('month')}-${obtener('day')}`;
    };

    for (const reserva of reservas) {
      const inicio = new Date(reserva.fechaInicio);
      const fin = new Date(reserva.fechaFin);
      if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime()) || inicio > fin) continue;

      const fechaInicio = fechaArgentina(inicio);
      const fechaFin = fechaArgentina(fin);

      if (reserva.tipoReserva === 'dia') {
        fechas.add(fechaInicio);
        continue;
      }

      const cursor = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth(), inicio.getUTCDate()));
      const limite = Date.UTC(
        fin.getUTCFullYear(), fin.getUTCMonth(), fin.getUTCDate()
      );
      // En modo día se bloquea también el checkout para impedir mezclar
      // modalidades en esa fecha. En modo noche se conserva el criterio previo.
      const incluirCheckout = tipoReserva === 'dia';
      while (incluirCheckout ? cursor.getTime() <= limite : cursor.getTime() < limite) {
        fechas.add(cursor.toISOString().slice(0, 10));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
    }

    return res.status(200).json({ success: true, fechas: Array.from(fechas).sort() });
  } catch (error) {
    console.error('Error consultando disponibilidad:', error);
    return res.status(500).json({ success: false, error: 'No se pudo verificar la disponibilidad' });
  }
};
