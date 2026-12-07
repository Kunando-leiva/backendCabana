import Reserva from '../models/Reserva.js';
import Cabana from '../models/Cabana.js';
import User from '../models/User.js';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { 
  calcularPrecioTotal, 
  obtenerDesglosePrecios,
  crearFechaArgentina,
  generarResumenPrecio
} from '../utils/precioCabana.js';

const fechaClaveArgentina = (valor) => {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(valor));
  const obtener = (tipo) => partes.find((parte) => parte.type === tipo)?.value;
  return `${obtener('year')}-${obtener('month')}-${obtener('day')}`;
};


// ============================================
// 1. NUEVA FUNCIÓN: CALCULAR PRECIO RESERVA
// ============================================
export const calcularPrecioReserva = async (req, res) => {
  try {
    const { fechaInicio, fechaFin, cabanaId } = req.body;
    
    console.log('🔢 calcularPrecioReserva - Recibido:', { fechaInicio, fechaFin, cabanaId });
    
    if (!fechaInicio || !fechaFin) {
      return res.status(400).json({ 
        success: false,
        error: 'Se requieren fechaInicio y fechaFin'
      });
    }
    
    const fechaInicioDate = crearFechaArgentina(fechaInicio);
    const fechaFinDate = crearFechaArgentina(fechaFin);
    
    // Validar que haya al menos 1 noche
    if (fechaInicioDate >= fechaFinDate) {
      return res.status(400).json({ 
        success: false,
        error: 'La fecha de salida debe ser posterior a la fecha de entrada' 
      });
    }
    
    const resumen = generarResumenPrecio(fechaInicioDate, fechaFinDate);
    
    console.log('💰 Precio calculado para', resumen.totalNoches, 'noches:', resumen.precioTotal);
    
    res.status(200).json({
      success: true,
      precioTotal: resumen.precioTotal,
      precioTotalFormateado: resumen.precioTotalFormateado,
      desglose: resumen.desgloseCompleto,
      totalNoches: resumen.totalNoches,
      cuentaPorTipo: resumen.desglosePorTipo,
      mensaje: `Precio para ${resumen.totalNoches} noche${resumen.totalNoches !== 1 ? 's' : ''} de alojamiento`,
      moneda: 'ARS (Pesos Argentinos)',
      detalles: `Check-in: ${resumen.desgloseCompleto[0]?.fecha} | Check-out: ${fechaFin}`
    });
    
  } catch (error) {
    console.error('Error calculando precio:', error);
    res.status(500).json({
      success: false,
      error: 'Error al calcular el precio',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};


// ============================================
// 2. crearReservaAdmin - VERSIÓN CORREGIDA
// ============================================
export const crearReservaAdmin = async (req, res) => {
  const { cabanaId, fechaInicio, fechaFin, huesped, tipoReserva = 'noche' } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(cabanaId || '')) {
    return res.status(400).json({ success: false, error: 'La cabaña seleccionada no es válida.' });
  }
  if (!['noche', 'dia'].includes(tipoReserva)) {
    return res.status(400).json({ success: false, error: 'El tipo de reserva no es válido.' });
  }
  const esFechaISO = (valor) => {
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
    const parsed = new Date(`${valor}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === valor;
  };
  if (!esFechaISO(fechaInicio) || !esFechaISO(fechaFin)) {
    return res.status(400).json({ success: false, error: 'Selecciona fechas válidas.' });
  }
  if (tipoReserva === 'noche' && fechaInicio >= fechaFin) {
    return res.status(400).json({ success: false, error: 'La salida debe ser posterior al ingreso.' });
  }
  if (tipoReserva === 'dia' && fechaInicio !== fechaFin) {
    return res.status(400).json({ success: false, error: 'El alquiler por día debe corresponder a una sola fecha.' });
  }

  const nombre = String(huesped?.nombre || '').trim();
  const apellido = String(huesped?.apellido || '').trim();
  const dni = String(huesped?.dni || '').replace(/\D/g, '');
  if (nombre.length < 2 || apellido.length < 2 || !/^\d{7,8}$/.test(dni)) {
    return res.status(400).json({ success: false, error: 'Completa nombre, apellido y un DNI válido de 7 u 8 números.' });
  }

  const tokenLock = randomUUID();
  const ahora = new Date();
  const venceLock = new Date(ahora.getTime() + 30000);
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
      { $set: { reservaLockToken: tokenLock, reservaLockUntil: venceLock } },
      { new: true }
    );

    if (!cabana) {
      const existe = await Cabana.exists({ _id: cabanaId });
      if (!existe) return res.status(404).json({ success: false, error: 'Cabaña no encontrada.' });
      return res.status(409).json({ success: false, error: 'La cabaña está procesando otra reserva. Intenta nuevamente.' });
    }
    lockAdquirido = true;

    let inicioBD;
    let finBD;
    let horaInicio = null;
    let horaFin = null;
    let precioTotal;

    if (tipoReserva === 'dia') {
      const config = cabana.alquilerDiurno || {};
      if (!config.habilitado || !Number.isFinite(Number(config.precio)) || Number(config.precio) <= 0) {
        return res.status(400).json({ success: false, error: 'Esta cabaña no tiene habilitado el alquiler por día o no tiene una tarifa válida.' });
      }
      horaInicio = config.horaInicio || '10:00';
      horaFin = config.horaFin || '20:00';
      const horaValida = (hora) => /^([01]\d|2[0-3]):[0-5]\d$/.test(hora);
      if (!horaValida(horaInicio) || !horaValida(horaFin) || horaInicio >= horaFin) {
        return res.status(400).json({ success: false, error: 'El horario de alquiler por día configurado en la cabaña no es válido.' });
      }
      inicioBD = new Date(`${fechaInicio}T${horaInicio}:00.000-03:00`);
      finBD = new Date(`${fechaInicio}T${horaFin}:00.000-03:00`);
      precioTotal = Number(config.precio);
    } else {
      inicioBD = new Date(`${fechaInicio}T12:00:00.000-03:00`);
      finBD = new Date(`${fechaFin}T10:00:00.000-03:00`);
      const resumen = generarResumenPrecio(crearFechaArgentina(fechaInicio), crearFechaArgentina(fechaFin));
      if (!resumen?.totalNoches || !Number.isFinite(resumen.precioTotal) || resumen.precioTotal <= 0) {
        return res.status(400).json({ success: false, error: 'No se pudo calcular un precio válido para esas fechas.' });
      }
      precioTotal = resumen.precioTotal;
    }

    const existentes = await Reserva.find({
      cabana: cabanaId,
      estado: { $in: ['pendiente', 'confirmada'] }
    }).select('_id fechaInicio fechaFin tipoReserva');

    const conflicto = existentes.find((reserva) => {
      const inicioExistente = fechaClaveArgentina(reserva.fechaInicio);
      const finExistente = fechaClaveArgentina(reserva.fechaFin);
      if (tipoReserva === 'dia') {
        return reserva.tipoReserva === 'dia'
          ? fechaInicio === inicioExistente
          : fechaInicio >= inicioExistente && fechaInicio <= finExistente;
      }
      if (reserva.tipoReserva === 'dia') {
        return inicioExistente >= fechaInicio && inicioExistente <= fechaFin;
      }
      return new Date(reserva.fechaInicio) < finBD && new Date(reserva.fechaFin) > inicioBD;
    });

    if (conflicto) {
      return res.status(409).json({
        success: false,
        error: 'La cabaña ya tiene una reserva que ocupa esa fecha o rango. Selecciona otras fechas.'
      });
    }

    const reserva = await Reserva.create({
      usuario: req.user?._id || req.user?.id || null,
      cabana: cabanaId,
      dni,
      fechaInicio: inicioBD,
      fechaFin: finBD,
      tipoReserva,
      horaInicio,
      horaFin,
      precioTotal,
      estado: 'confirmada',
      origen: 'admin',
      huesped: {
        nombre,
        apellido,
        dni,
        direccion: String(huesped?.direccion || '').trim(),
        telefono: String(huesped?.telefono || '').trim(),
        email: String(huesped?.email || '').trim().toLowerCase()
      }
    });

    await Cabana.updateOne(
      { _id: cabanaId },
      { $push: { fechasReservadas: { fechaInicio: inicioBD, fechaFin: finBD, reservaId: reserva._id } } }
    );

    return res.status(201).json({
      success: true,
      data: {
        ...reserva.toObject(),
        cabana: { _id: cabana._id, nombre: cabana.nombre, precio: cabana.precio }
      }
    });
  } catch (error) {
    console.error('Error en crearReservaAdmin:', error);
    if (error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        error: 'Error de validación',
        details: Object.values(error.errors).map((item) => item.message)
      });
    }
    return res.status(500).json({
      success: false,
      error: 'Error interno al crear la reserva',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  } finally {
    if (lockAdquirido) {
      await Cabana.updateOne(
        { _id: cabanaId, reservaLockToken: tokenLock },
        { $unset: { reservaLockToken: 1, reservaLockUntil: 1 } }
      ).catch((error) => console.error('No se pudo liberar el bloqueo de reserva admin:', error));
    }
  }
};

export const actualizarReserva = async (req, res) => {
  const reservaId = req.params.id;
  const { fechaInicio, fechaFin, estado, huesped, cabana } = req.body || {};
  const esFechaISO = (valor) => {
    if (typeof valor !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(valor)) return false;
    const parsed = new Date(`${valor}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === valor;
  };
  const fechaDesdeISO = (fecha, hora) => new Date(`${fecha}T${hora}:00.000-03:00`);

  let lockToken = null;
  let lockCabanaId = null;

  try {
    if (!mongoose.Types.ObjectId.isValid(reservaId)) {
      return res.status(400).json({ success: false, error: 'ID de reserva inválido.' });
    }

    const reservaActual = await Reserva.findById(reservaId);
    if (!reservaActual) {
      return res.status(404).json({ success: false, error: 'Reserva no encontrada.' });
    }

    const cabanaId = cabana || reservaActual.cabana.toString();
    if (!mongoose.Types.ObjectId.isValid(cabanaId)) {
      return res.status(400).json({ success: false, error: 'La cabaña seleccionada no es válida.' });
    }

    const cabanaDestino = await Cabana.findById(cabanaId);
    if (!cabanaDestino) {
      return res.status(404).json({ success: false, error: 'Cabaña no encontrada.' });
    }

    const fechaOriginalInicio = fechaClaveArgentina(reservaActual.fechaInicio);
    const fechaOriginalFin = fechaClaveArgentina(reservaActual.fechaFin);
    const diaUnico = reservaActual.tipoReserva === 'dia';

    const inicioISO = fechaInicio === undefined ? fechaOriginalInicio : fechaInicio;
    const finISO = diaUnico
      ? inicioISO
      : (fechaFin === undefined ? fechaOriginalFin : fechaFin);

    if (!esFechaISO(inicioISO) || !esFechaISO(finISO)) {
      return res.status(400).json({ success: false, error: 'Selecciona fechas válidas.' });
    }
    if (diaUnico && fechaFin !== undefined && fechaFin !== inicioISO) {
      return res.status(400).json({ success: false, error: 'El alquiler por día debe corresponder a una sola fecha.' });
    }
    if (!diaUnico && inicioISO >= finISO) {
      return res.status(400).json({ success: false, error: 'La salida debe ser posterior al ingreso.' });
    }

    let nuevaFechaInicio;
    let nuevaFechaFin;
    let nuevoPrecioTotal = reservaActual.precioTotal;
    let horaInicio = reservaActual.horaInicio || null;
    let horaFin = reservaActual.horaFin || null;

    if (diaUnico) {
      const config = cabanaDestino.alquilerDiurno || {};
      if (!config.habilitado || !Number.isFinite(Number(config.precio)) || Number(config.precio) <= 0) {
        return res.status(400).json({ success: false, error: 'La cabaña seleccionada no tiene habilitado un alquiler diario con tarifa válida.' });
      }
      horaInicio = config.horaInicio || '10:00';
      horaFin = config.horaFin || '20:00';
      const horaValida = (hora) => typeof hora === 'string' && /^([01]\\d|2[0-3]):[0-5]\\d$/.test(hora);
      if (!horaValida(horaInicio) || !horaValida(horaFin) || horaInicio >= horaFin) {
        return res.status(400).json({ success: false, error: 'El horario de alquiler diario de la cabaña no es válido.' });
      }
      nuevaFechaInicio = fechaDesdeISO(inicioISO, horaInicio);
      nuevaFechaFin = fechaDesdeISO(inicioISO, horaFin);
      nuevoPrecioTotal = Number(config.precio);
    } else {
      nuevaFechaInicio = fechaDesdeISO(inicioISO, '12:00');
      nuevaFechaFin = fechaDesdeISO(finISO, '10:00');
      if (fechaInicio !== undefined || fechaFin !== undefined) {
        const resumen = generarResumenPrecio(crearFechaArgentina(inicioISO), crearFechaArgentina(finISO));
        if (!resumen?.totalNoches || !Number.isFinite(resumen.precioTotal) || resumen.precioTotal <= 0) {
          return res.status(400).json({ success: false, error: 'No se pudo calcular un precio válido para esas fechas.' });
        }
        nuevoPrecioTotal = resumen.precioTotal;
      }
      horaInicio = null;
      horaFin = null;
    }

    const nuevoEstado = estado === undefined ? reservaActual.estado : estado;
    if (!['pendiente', 'confirmada', 'cancelada'].includes(nuevoEstado)) {
      return res.status(400).json({ success: false, error: 'El estado de la reserva no es válido.' });
    }

    // Bloqueo atómico por cabaña para evitar dos modificaciones simultáneas.
    lockToken = randomUUID();
    lockCabanaId = cabanaId;
    const ahora = new Date();
    const cabanaBloqueada = await Cabana.findOneAndUpdate(
      {
        _id: cabanaId,
        $or: [
          { reservaLockUntil: { $exists: false } },
          { reservaLockUntil: null },
          { reservaLockUntil: { $lt: ahora } }
        ]
      },
      { $set: { reservaLockToken: lockToken, reservaLockUntil: new Date(ahora.getTime() + 30000) } },
      { new: true }
    );
    if (!cabanaBloqueada) {
      return res.status(409).json({ success: false, error: 'La cabaña está procesando otra reserva. Intenta nuevamente.' });
    }

    if (nuevoEstado !== 'cancelada') {
      const reservasOtras = await Reserva.find({
        cabana: cabanaId,
        _id: { $ne: reservaId },
        estado: { $in: ['pendiente', 'confirmada'] }
      }).select('fechaInicio fechaFin tipoReserva');

      const conflicto = reservasOtras.find((otra) => {
        const inicioOtra = fechaClaveArgentina(otra.fechaInicio);
        const finOtra = fechaClaveArgentina(otra.fechaFin);
        if (diaUnico) {
          return otra.tipoReserva === 'dia'
            ? inicioISO === inicioOtra
            : inicioISO >= inicioOtra && inicioISO <= finOtra;
        }
        if (otra.tipoReserva === 'dia') {
          return inicioOtra >= inicioISO && inicioOtra <= finISO;
        }
        return new Date(otra.fechaInicio) < nuevaFechaFin &&
          new Date(otra.fechaFin) > nuevaFechaInicio;
      });

      if (conflicto) {
        return res.status(409).json({ success: false, error: 'La cabaña ya tiene otra reserva que ocupa esa fecha o rango.' });
      }
    }

    const actualizacion = {
      fechaInicio: nuevaFechaInicio,
      fechaFin: nuevaFechaFin,
      estado: nuevoEstado,
      cabana: cabanaId,
      precioTotal: nuevoPrecioTotal,
      horaInicio,
      horaFin
    };
    if (huesped !== undefined) actualizacion.huesped = huesped;

    const reservaActualizada = await Reserva.findByIdAndUpdate(
      reservaId,
      { $set: actualizacion },
      { new: true, runValidators: true }
    ).populate('cabana usuario');

    return res.status(200).json({ success: true, data: reservaActualizada });
  } catch (error) {
    console.error('Error en actualizarReserva:', error);
    return res.status(error.name === 'ValidationError' ? 400 : 500).json({
      success: false,
      error: error.name === 'ValidationError' ? error.message : 'No se pudo actualizar la reserva.',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  } finally {
    if (lockToken && lockCabanaId) {
      await Cabana.updateOne(
        { _id: lockCabanaId, reservaLockToken: lockToken },
        { $unset: { reservaLockToken: 1, reservaLockUntil: 1 } }
      ).catch((error) => console.error('No se pudo liberar el bloqueo al actualizar reserva:', error));
    }
  }
};

// ============================================
// 4. FUNCIONES EXISTENTES (con logging)
// ============================================
export const obtenerReservas = async (req, res) => {
  try {
    console.log('📋 obtenerReservas para admin');
    
    if (req.user.rol !== 'admin') {
      return res.status(403).json({ 
        success: false,
        error: 'Acceso no autorizado' 
      });
    }

    const reservas = await Reserva.find({})
      .populate({
        path: 'usuario',
        select: 'nombre email'
      })
      .populate({
        path: 'cabana',
        select: 'nombre precio'
      })
      .sort({ createdAt: -1 });

    console.log(`📊 ${reservas.length} reservas encontradas`);
    
    res.status(200).json({
      success: true,
      count: reservas.length,
      data: reservas
    });
  } catch (error) {
    console.error('Error en obtenerReservas:', error);
    
    res.status(500).json({ 
      success: false,
      error: 'Error al obtener reservas',
      details: process.env.NODE_ENV === 'development' ? {
        message: error.message,
        stack: error.stack
      } : undefined
    });
  }
};

export const listarMisReservas = async (req, res) => {
  try {
    console.log('📋 listarMisReservas para usuario:', req.user.id);
    
    const reservas = await Reserva.find({ usuario: req.user.id })
      .populate('cabana')
      .sort({ fechaInicio: -1 });
    
    console.log(`📊 ${reservas.length} reservas del usuario`);
    
    res.status(200).json({
      success: true,
      data: reservas
    });
  } catch (error) {
    console.error('Error en listarMisReservas:', error);
    res.status(400).json({ 
      success: false,
      error: error.message 
    });
  }
};

export const eliminarReserva = async (req, res) => {
  try {
    console.log('🗑️ Eliminando reserva ID:', req.params.id);
    
    const reserva = await Reserva.findByIdAndDelete(req.params.id);
    if (!reserva) {
      return res.status(404).json({ 
        success: false, 
        error: 'Reserva no encontrada' 
      });
    }
    
    await Cabana.findByIdAndUpdate(reserva.cabana, {
      $pull: { fechasReservadas: { reservaId: reserva._id } }
    });
    
    console.log('✅ Reserva eliminada correctamente');
    
    res.json({ 
      success: true, 
      message: 'Reserva eliminada correctamente',
      deletedId: reserva._id 
    });
  } catch (error) {
    console.error('Error en eliminarReserva:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Error al eliminar reserva',
      details: error.message 
    });
  }
};

export const listarTodasReservas = async (req, res) => {
  try {
    if (req.user.rol !== "admin") {
      return res.status(403).json({ 
        success: false,
        error: "Acceso denegado" 
      });
    }
    
    console.log('📋 listarTodasReservas');
    
    const reservas = await Reserva.find()
      .populate("usuario cabana")
      .sort({ fechaInicio: -1 });
    
    console.log(`📊 ${reservas.length} reservas totales`);
    
    res.status(200).json({
      success: true,
      data: reservas
    });
  } catch (error) {
    console.error('Error en listarTodasReservas:', error);
    res.status(400).json({ 
      success: false,
      error: error.message 
    });
  }
};

export const filtrarReservas = async (req, res) => {
  try {
    const { cabanaId, fechaInicio, fechaFin } = req.query;
    const filtro = {};

    console.log('🔍 filtrarReservas:', { cabanaId, fechaInicio, fechaFin });

    if (cabanaId) filtro.cabana = cabanaId;
    if (fechaInicio && fechaFin) {
      filtro.fechaInicio = { $gte: new Date(fechaInicio) };
      filtro.fechaFin = { $lte: new Date(fechaFin) };
    }

    const reservas = await Reserva.find(filtro)
      .populate("cabana")
      .sort({ fechaInicio: -1 });
    
    console.log(`📊 ${reservas.length} reservas encontradas con filtro`);
    
    res.status(200).json({
      success: true,
      data: reservas
    });
  } catch (error) {
    console.error('Error en filtrarReservas:', error);
    res.status(400).json({ 
      success: false,
      error: error.message 
    });
  }
};

export const obtenerReservasAdmin = async (req, res) => {
  try {
    const { page = 1, limit = 10, estado, fechaInicio, fechaFin } = req.query;
    
    console.log('📋 obtenerReservasAdmin - Página:', page);
    
    const filter = {};
    if (estado) filter.estado = estado;
    if (fechaInicio && fechaFin) {
      filter.fechaInicio = { $gte: new Date(fechaInicio) };
      filter.fechaFin = { $lte: new Date(fechaFin) };
    }

    const [reservas, total] = await Promise.all([
      Reserva.find(filter)
        .populate('usuario', 'nombre email')
        .populate('cabana', 'nombre precio')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Reserva.countDocuments(filter)
    ]);

    const pages = Math.ceil(total / limit);

    console.log(`📊 ${total} reservas totales, ${pages} páginas`);
    
    res.status(200).json({
      success: true,
      data: reservas,
      total,
      pages,
      currentPage: parseInt(page)
    });
  } catch (error) {
    console.error('Error en obtenerReservasAdmin:', error);
    res.status(500).json({ 
      success: false,
      error: 'Error al obtener reservas',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

export const obtenerReservaById = async (req, res) => {
  try {
    console.log('🔍 obtenerReservaById - ID:', req.params.id);
    
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ 
        success: false,
        error: 'ID de reserva inválido' 
      });
    }

    const reserva = await Reserva.findById(req.params.id)
      .populate({
        path: 'usuario',
        select: 'nombre email',
        options: { lean: true }
      })
      .populate({
        path: 'cabana',
        select: 'nombre precio imagenes',
        options: { 
          lean: true,
          virtuals: false 
        }
      })
      .lean();
    
    if (!reserva) {
      return res.status(404).json({ 
        success: false,
        error: 'Reserva no encontrada' 
      });
    }
    
    const fechaInicio = new Date(reserva.fechaInicio);
    const fechaFin = new Date(reserva.fechaFin);
    const desglose = obtenerDesglosePrecios(fechaInicio, fechaFin);
    
    console.log('📅 Reserva encontrada:', {
      id: reserva._id,
      fechaInicio: fechaInicio.toISOString().split('T')[0],
      fechaFin: fechaFin.toISOString().split('T')[0],
      noches: Math.floor((fechaFin - fechaInicio) / (1000 * 60 * 60 * 24))
    });
    
    const reservaFormateada = {
      ...reserva,
      fechaInicio: reserva.fechaInicio?.toISOString().split('T')[0] || '',
      fechaFin: reserva.fechaFin?.toISOString().split('T')[0] || '',
      precioDesglose: desglose.desglose,
      cabana: reserva.cabana ? {
        _id: reserva.cabana._id,
        nombre: reserva.cabana.nombre,
        precio: reserva.cabana.precio,
        imagenes: Array.isArray(reserva.cabana.imagenes) ? 
          reserva.cabana.imagenes.map(img => ({
            _id: img._id,
            url: img.url || `/api/images/${img.fileId}`
          })) : []
      } : null
    };
    
    res.status(200).json({ 
      success: true, 
      data: reservaFormateada 
    });
  } catch (error) {
    console.error('Error en obtenerReservaById:', error);
    res.status(500).json({ 
      success: false,
      error: 'Error al obtener reserva',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

// 🔥 FUNCIÓN CORREGIDA Y MEJORADA CON LOGGING
// 🔥 FUNCIÓN CORREGIDA - VERSIÓN GENERAL DEFINITIVA
export const getFechasOcupadas = async (req, res) => {
  try {
    const { cabanaId, startDate, endDate } = req.query;

    console.log('📅 getFechasOcupadas - Solicitud:', { cabanaId, startDate, endDate });

    if (cabanaId && !mongoose.Types.ObjectId.isValid(cabanaId)) {
      return res.status(400).json({ 
        success: false,
        error: 'ID de cabaña inválido'
      });
    }

    const query = { estado: { $ne: 'cancelada' } };
    
    if (cabanaId) {
      query.cabana = cabanaId;
    }
    
    const reservas = await Reserva.find(query)
      .select('fechaInicio fechaFin cabana')
      .lean();

    console.log(`📊 ${reservas.length} reservas encontradas`);

    // 🔥 NUEVA LÓGICA: Separar días de check-in y noches ocupadas
    const nochesOcupadas = new Set(); // Días donde se DUERME (check-in hasta check-out-1)
    const diasCheckIn = new Set();    // Días donde hay ENTRADA (check-in)
    
    reservas.forEach((reserva) => {
      try {
        const fechaInicio = new Date(reserva.fechaInicio);
        const fechaFin = new Date(reserva.fechaFin);
        
        // Normalizar a UTC
        const inicioUTC = new Date(Date.UTC(
          fechaInicio.getUTCFullYear(),
          fechaInicio.getUTCMonth(),
          fechaInicio.getUTCDate()
        ));
        
        const finUTC = new Date(Date.UTC(
          fechaFin.getUTCFullYear(),
          fechaFin.getUTCMonth(),
          fechaFin.getUTCDate()
        ));
        
        const inicioStr = inicioUTC.toISOString().split('T')[0];
        const finStr = finUTC.toISOString().split('T')[0];
        
        console.log(`📅 Reserva: ${inicioStr} → ${finStr}`);
        
        // 🔥 REGLA DE NEGOCIO:
        // 1. Las NOCHES OCUPADAS son desde fechaInicio HASTA fechaFin-1
        // 2. Los días de CHECK-IN (fechaInicio) están disponibles para CHECK-OUT hasta las 10AM
        
        // Marcar noches ocupadas (días donde se duerme)
        const fechaActual = new Date(inicioUTC);
        while (fechaActual.toISOString().split('T')[0] < finStr) {
          const fechaStr = fechaActual.toISOString().split('T')[0];
          nochesOcupadas.add(fechaStr);
          console.log(`   🛌 Noche ocupada: ${fechaStr}`);
          fechaActual.setUTCDate(fechaActual.getUTCDate() + 1);
        }
        
        // Marcar día de check-in (entrada 12PM)
        diasCheckIn.add(inicioStr);
        console.log(`   🔓 Día check-in (disponible para check-out hasta 10AM): ${inicioStr}`);
        
      } catch (error) {
        console.warn(`⚠️ Error:`, error.message);
      }
    });

    // 🔥 Decidir qué días mostrar como "ocupados" en el calendario:
    // Mostramos SOLO las noches ocupadas, NO los días de check-in
    const fechasAMostrar = [...nochesOcupadas].sort();

    console.log(`📊 RESULTADO:`);
    console.log(`   - Noches ocupadas: ${nochesOcupadas.size}`);
    console.log(`   - Días check-in (disponibles para check-out): ${diasCheckIn.size}`);
    console.log(`   - Total fechas a mostrar: ${fechasAMostrar.length}`);
    
    // Verificación específica para el 20 de febrero
    if (diasCheckIn.has('2026-02-20')) {
      console.log('✅ 2026-02-20 es check-in (disponible para check-out)');
    }
    if (nochesOcupadas.has('2026-02-20')) {
      console.log('✅ 2026-02-20 es noche ocupada');
    }

    res.status(200).json({
      success: true,
      fechas: fechasAMostrar,        // Solo noches ocupadas
      data: fechasAMostrar,
      total: fechasAMostrar.length,
      mensaje: `Se encontraron ${fechasAMostrar.length} noches ocupadas`
    });

  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ 
      success: false,
      error: 'Error al obtener fechas ocupadas'
    });
  }
};

// ============================================
// NUEVO ENDPOINT: OBTENER CABAÑAS DISPONIBLES
// ============================================
export const getCabanasDisponibles = async (req, res) => {
  try {
    const { fechaInicio, fechaFin } = req.query;

    console.log('🏨 Buscando cabañas disponibles...');
    console.log('📅 Fechas solicitadas:', { fechaInicio, fechaFin });

    // Validaciones básicas
    if (!fechaInicio || !fechaFin) {
      return res.status(400).json({
        success: false,
        error: 'Se requieren fechaInicio y fechaFin en formato YYYY-MM-DD'
      });
    }

    // Crear fechas - usar UTC para consistencia
    const fechaInicioDate = new Date(fechaInicio + 'T12:00:00Z');
    const fechaFinDate = new Date(fechaFin + 'T10:00:00Z');
    
    if (isNaN(fechaInicioDate.getTime()) || isNaN(fechaFinDate.getTime())) {
      return res.status(400).json({
        success: false,
        error: 'Formato de fecha inválido. Use YYYY-MM-DD'
      });
    }

    if (fechaInicioDate >= fechaFinDate) {
      return res.status(400).json({
        success: false,
        error: 'La fecha de fin debe ser posterior a la fecha de inicio'
      });
    }

    console.log('🔍 Buscando reservas conflictivas...');
    
    // 🔥 NUEVA LÓGICA: Usar la misma que getFechasOcupadas
    // Una cabaña está ocupada si hay una reserva que cubra ALGUNA de las noches
    // Las noches son desde fechaInicioDate hasta fechaFinDate-1
    
    const reservasEnRango = await Reserva.find({
      estado: { $ne: 'cancelada' },
      $or: [
        // Caso 1: Reserva que comienza antes de nuestro check-out y termina después de nuestro check-in
        // Pero NO considerar si termina exactamente el día de nuestro check-out (check-out válido)
        {
          fechaInicio: { $lt: fechaFinDate },  // Comienza antes de que nos vayamos
          fechaFin: { $gt: fechaInicioDate }    // Termina después de que llegamos
        }
      ]
    })
    .select('cabana fechaInicio fechaFin')
    .lean();

    console.log(`📊 Reservas encontradas: ${reservasEnRango.length}`);

    // 🔥 FILTRADO ADICIONAL: Excluir reservas que terminan exactamente el día de check-out
    const reservasConflictivas = reservasEnRango.filter(reserva => {
      const reservaFinDate = new Date(reserva.fechaFin);
      const reservaInicioDate = new Date(reserva.fechaInicio);
      
      // Normalizar a YYYY-MM-DD para comparación
      const reservaFinStr = reservaFinDate.toISOString().split('T')[0];
      const fechaFinStr = fechaFinDate.toISOString().split('T')[0];
      const reservaInicioStr = reservaInicioDate.toISOString().split('T')[0];
      
      // Si la reserva termina el mismo día de nuestro check-out, NO es conflicto
      if (reservaFinStr === fechaFinStr) {
        console.log(`✅ Reserva termina el día de check-out (${reservaFinStr}), NO bloquea`);
        return false;
      }
      
      // Si la reserva comienza el mismo día de nuestro check-out después de las 10AM, NO es conflicto
      if (reservaInicioStr === fechaFinStr) {
        console.log(`✅ Reserva comienza el día de check-out (${reservaInicioStr}), disponible para check-out hasta 10AM`);
        return false;
      }
      
      console.log(`❌ Reserva conflictiva: ${reservaInicioStr} → ${reservaFinStr}`);
      return true;
    });

    console.log(`📊 Reservas conflictivas después de filtrar: ${reservasConflictivas.length}`);

    // IDs de cabañas ocupadas
    const cabanasOcupadasIds = new Set();
    reservasConflictivas.forEach((reserva) => {
      cabanasOcupadasIds.add(reserva.cabana.toString());
    });

    console.log(`📋 Cabañas ocupadas: ${Array.from(cabanasOcupadasIds).length}`);

    // Obtener cabañas disponibles
    console.log('🔍 Obteniendo cabañas disponibles con populate...');
    
    const cabanasDisponibles = await Cabana.find({
      _id: { $nin: Array.from(cabanasOcupadasIds) }
    })
    .populate({
      path: 'images',
      select: 'url filename _id',
      match: { url: { $exists: true } }
    })
    .populate({
      path: 'imagenPrincipal',
      select: 'url filename _id'
    })
    .lean();

    console.log(`📄 Cabañas disponibles encontradas: ${cabanasDisponibles.length}`);

    // Procesar respuesta
    const API_URL = process.env.API_URL || 'http://localhost:5000';
    
    const response = cabanasDisponibles.map(cabana => {
      const imagen = cabana.images?.[0]?.url || 
                   cabana.imagenPrincipal || 
                   `${API_URL}/default-cabana.jpg`;

      return {
        _id: cabana._id,
        nombre: cabana.nombre,
        descripcion: cabana.descripcion || '',
        capacidad: cabana.capacidad || 2,
        precio: cabana.precio || 0,
        servicios: Array.isArray(cabana.servicios) ? cabana.servicios : [],
        comodidades: Array.isArray(cabana.comodidades) ? cabana.comodidades : [],
        imagenPrincipal: imagen.startsWith('http') ? imagen : `${API_URL}${imagen.startsWith('/') ? '' : '/'}${imagen}`,
        imagenes: (cabana.images || []).map(img => ({
          _id: img._id,
          url: img.url?.startsWith('http') ? img.url : `${API_URL}${img.url?.startsWith('/') ? '' : '/'}${img.url}`,
          filename: img.filename || 'imagen.jpg'
        })),
        disponible: true,
        createdAt: cabana.createdAt,
        updatedAt: cabana.updatedAt
      };
    });

    console.log(`🎉 ${response.length} cabañas procesadas correctamente`);

    res.status(200).json({
      success: true,
      count: response.length,
      data: response,
      metadata: {
        fechaSolicitada: { 
          checkIn: fechaInicioDate.toISOString(),
          checkOut: fechaFinDate.toISOString()
        },
        totalCabanas: await Cabana.countDocuments(),
        cabanasOcupadas: Array.from(cabanasOcupadasIds).length
      }
    });

  } catch (error) {
    console.error('❌ Error en getCabanasDisponibles:', error);
    res.status(500).json({
      success: false,
      error: 'Error al buscar cabañas disponibles',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};