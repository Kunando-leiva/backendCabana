import express from 'express';
import { 
  listarMisReservas,  
  eliminarReserva, 
  actualizarReserva, 
  filtrarReservas, 
  crearReservaAdmin,
  obtenerReservaById, 
  obtenerReservasAdmin, 
  calcularPrecioReserva,
  getCabanasDisponibles,
  
} from '../controllers/reservaController.js';
import { getCabanasDisponiblesV2 } from '../controllers/getCabanasDisponiblesV2.js';
import { getFechasOcupadasSeguras } from '../controllers/reservasDisponibilidadController.js';
import { crearSolicitudReserva } from '../controllers/reservaSolicitudController.js';
import { auth, isAdmin } from '../middlewares/auth.js';
import Reserva from '../models/Reserva.js';
import Cabana from '../models/Cabana.js';
import mongoose from 'mongoose';

const router = express.Router();

// ============================================
// RUTA PÚBLICA PARA CALCULAR PRECIOS
// ============================================
router.post('/calcular-precio', calcularPrecioReserva);
router.post('/solicitud', crearSolicitudReserva);

// ============================================
// RUTAS PARA ADMIN
// ============================================
router.get('/admin', auth, isAdmin, obtenerReservasAdmin);
router.post('/admin/crear', auth, isAdmin, crearReservaAdmin);
router.put('/admin/:id', auth, isAdmin, actualizarReserva);
router.delete('/admin/eliminar/:id', auth, isAdmin, eliminarReserva);
router.get('/admin/filtrar', auth, filtrarReservas);

// ============================================
// RUTA PARA USUARIOS
// ============================================
router.get('/mis-reservas', auth, listarMisReservas);

router.get('/admin/:id', auth, isAdmin, async (req, res, next) => {
  try {
    await obtenerReservaById(req, res);
  } catch (error) {
    next(error);
  }
});

router.get('/disponibles', getCabanasDisponibles);




/**
 * Diagnóstico de solo lectura para validar que el backend desplegado soporta
 * alquiler diario y que la configuración de una cabaña quedó persistida.
 * Protegido para administradores: nunca expone credenciales ni datos de huéspedes.
 */
router.get('/diagnostico-diario', auth, isAdmin, async (req, res) => {
  try {
    const { cabanaId } = req.query;
    if (cabanaId && !mongoose.Types.ObjectId.isValid(cabanaId)) {
      return res.status(400).json({ success: false, error: 'ID de cabaña inválido.' });
    }

    const schema = {
      alquilerDiurno: Boolean(Cabana.schema.path('alquilerDiurno.habilitado')),
      tipoReserva: Boolean(Reserva.schema.path('tipoReserva')),
      horarioDiurno: Boolean(Reserva.schema.path('horaInicio') && Reserva.schema.path('horaFin'))
    };

    let cabana = null;
    if (cabanaId) {
      const documento = await Cabana.findById(cabanaId).select('nombre alquilerDiurno').lean();
      if (!documento) {
        return res.status(404).json({ success: false, error: 'Cabaña no encontrada.' });
      }
      cabana = {
        id: documento._id,
        nombre: documento.nombre,
        alquilerDiurno: documento.alquilerDiurno || {
          habilitado: false, horaInicio: '10:00', horaFin: '20:00', precio: 0
        }
      };
    }

    const listo = mongoose.connection.readyState === 1 &&
      schema.alquilerDiurno && schema.tipoReserva && schema.horarioDiurno;

    return res.status(listo ? 200 : 503).json({
      success: listo,
      feature: 'reservas-diarias',
      databaseConnected: mongoose.connection.readyState === 1,
      schema,
      cabana
    });
  } catch (error) {
    console.error('Error en diagnóstico de reservas diarias:', error);
    return res.status(500).json({ success: false, error: 'No se pudo ejecutar el diagnóstico.' });
  }
});

// Endpoint para fechas ocupadas
router.get('/ocupadas', getFechasOcupadasSeguras);

// En tu archivo de rutas (ej: routes/reservas.js)
router.get('/disponibles-v2', getCabanasDisponiblesV2);

export default router;