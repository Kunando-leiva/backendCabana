import mongoose from 'mongoose';
import Reserva from '../models/Reserva.js';

// Devuelve únicamente las noches ocupadas. El día de salida no se bloquea:
// permite el check-in de otra reserva el mismo día del checkout.
export const getFechasOcupadasSeguras = async (req, res) => {
  try {
    const { cabanaId } = req.query;
    const filtro = { estado: { $in: ['pendiente', 'confirmada'] } };

    if (cabanaId) {
      if (!mongoose.Types.ObjectId.isValid(cabanaId)) {
        return res.status(400).json({
          success: false,
          error: 'ID de cabaña inválido'
        });
      }
      filtro.cabana = cabanaId;
    }

    const reservas = await Reserva.find(filtro)
      .select('fechaInicio fechaFin')
      .lean();

    const fechas = new Set();

    for (const reserva of reservas) {
      const inicio = new Date(reserva.fechaInicio);
      const fin = new Date(reserva.fechaFin);

      if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime()) || inicio >= fin) {
        continue;
      }

      const noche = new Date(Date.UTC(
        inicio.getUTCFullYear(),
        inicio.getUTCMonth(),
        inicio.getUTCDate()
      ));
      const checkout = Date.UTC(
        fin.getUTCFullYear(),
        fin.getUTCMonth(),
        fin.getUTCDate()
      );

      while (noche.getTime() < checkout) {
        fechas.add(noche.toISOString().slice(0, 10));
        noche.setUTCDate(noche.getUTCDate() + 1);
      }
    }

    return res.status(200).json({
      success: true,
      fechas: Array.from(fechas).sort()
    });
  } catch (error) {
    console.error('Error consultando disponibilidad:', error);
    return res.status(500).json({
      success: false,
      error: 'No se pudo verificar la disponibilidad'
    });
  }
};
