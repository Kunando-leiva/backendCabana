import assert from 'node:assert/strict';

const API_URL = (process.env.API_URL || '').replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const CABANA_ID = process.env.CABANA_ID || '';

assert(API_URL, 'Falta API_URL (URL del backend a probar).');
assert(ADMIN_TOKEN, 'Falta ADMIN_TOKEN (token de una sesión administradora).');
assert(CABANA_ID, 'Falta CABANA_ID (ID de una cabaña configurada para alquiler diario).');

const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };

async function getJson(path) {
  const response = await fetch(`${API_URL}${path}`, { headers });
  const body = await response.json().catch(() => ({}));
  assert.equal(response.ok, true, `GET ${path} devolvió HTTP ${response.status}: ${body.error || 'sin detalle'}`);
  assert.equal(body.success, true, `GET ${path} no confirmó success=true`);
  return body;
}

const diagnostico = await getJson(
  `/api/reservas/diagnostico-diario?cabanaId=${encodeURIComponent(CABANA_ID)}`
);

assert.equal(diagnostico.feature, 'reservas-diarias', 'El backend no informa soporte de reservas diarias.');
assert.equal(diagnostico.databaseConnected, true, 'La base de datos no está conectada.');
assert.equal(diagnostico.schema?.alquilerDiurno, true, 'Falta el campo alquilerDiurno en el esquema de cabañas.');
assert.equal(diagnostico.schema?.tipoReserva, true, 'Falta tipoReserva en el esquema de reservas.');
assert.equal(diagnostico.schema?.horarioDiurno, true, 'Faltan horaInicio/horaFin en el esquema de reservas.');
assert.equal(diagnostico.cabana?.alquilerDiurno?.habilitado, true, 'La configuración diaria no quedó guardada o está deshabilitada.');
assert.ok(Number(diagnostico.cabana.alquilerDiurno.precio) > 0, 'La tarifa diaria guardada debe ser mayor que cero.');

for (const tipoReserva of ['noche', 'dia']) {
  const disponibilidad = await getJson(
    `/api/reservas/ocupadas?cabanaId=${encodeURIComponent(CABANA_ID)}&tipoReserva=${tipoReserva}`
  );
  assert.ok(Array.isArray(disponibilidad.fechas), `La disponibilidad para ${tipoReserva} no devolvió un array de fechas.`);
}

console.log('OK: backend conectado, configuración diaria persistida y disponibilidad noche/día respondiendo.');
console.log(`Cabaña verificada: ${diagnostico.cabana.nombre} (${CABANA_ID})`);
