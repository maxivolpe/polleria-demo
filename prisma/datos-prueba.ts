/**
 * GENERADOR DE DATOS DE PRUEBA — "Limón & Chimi"
 * ==============================================
 *
 * Deja la base lista para una prueba real en el local:
 *
 *  1. Stock cargado en los DOS locales (comida suficiente para vender todo un
 *     turno sin quedarse sin nada).
 *  2. Dos semanas de historia cerrada (turnos, ventas, gastos, retiros,
 *     mermas, atenciones, alertas) para que TODOS los tableros de admin —
 *     dashboard, los 8 reportes, auditoría, alertas, trazabilidad — tengan
 *     datos con forma realista.
 *  3. El Local 1 queda SIN turno abierto y con el último cierre en 0 efectivo
 *     y 0 pollos marcados, así mañana el cajero abre cargando 0 y 0 y el
 *     arqueo ciego cuadra sin bloquearse.
 *
 * Cómo corre
 * ----------
 *   npx tsx prisma/datos-prueba.ts                → genera todo
 *   npx tsx prisma/datos-prueba.ts --limpiar      → borra lo transaccional y regenera
 *   npx tsx prisma/datos-prueba.ts --solo-limpiar → borra y no genera
 *
 * Requiere que `npm run seed` ya haya corrido (catálogo, precios, fichas).
 *
 * Por qué llama a los SERVICES y no escribe Prisma a mano
 * ------------------------------------------------------
 * Escribir las tablas directo daría datos que "se ven bien" pero mienten: sin
 * MovimientoStock coherente, sin auditoría, sin alertas, sin arqueos
 * calculados. Acá todo pasa por el mismo código que usa la app, así que si un
 * flujo está roto, este script se rompe — que es exactamente lo que conviene
 * descubrir hoy y no mañana en el mostrador.
 *
 * Fechas
 * ------
 * Los services estampan `new Date()`. Para repartir la historia en dos semanas
 * se corren las operaciones "ahora" y después se desplazan hacia atrás todas
 * las filas creadas en ese bloque (ver `desplazar()`).
 *
 * Comanderas
 * ----------
 * NO se configura ninguna a propósito. Con el backend en Railway y la
 * impresora en la LAN del local, la IP nunca es alcanzable: cada pedido
 * esperaría el timeout del socket y llenaría la pantalla del cajero de avisos
 * de fallo. El sistema entero se demuestra sin impresoras.
 */
import 'dotenv/config';

// ── Tolerancia a los cortes de la base ───────────────────────────────────────
//
// Generar todo esto contra una base en la nube son decenas de miles de idas y
// vueltas a lo largo de más de una hora. En ese tiempo Neon suspende el
// compute por inactividad, lo reinicia, o el pool se queda sin conexiones
// libres — y una corrida entera se cae por un corte de tres segundos.
//
// Dos defensas:
//  1. Más paciencia en el pool (abajo, sobre la URL).
//  2. Reintentos con espera creciente sobre TODO lo que toca la base
//     (`reintentar` + `conReintentos`, más abajo).
//
// Se toca la URL antes de importar nada de Prisma: el cliente lee la variable
// al instanciarse, así que después ya sería tarde.
const urlBase = process.env.DATABASE_URL ?? '';
if (urlBase && !urlBase.includes('pool_timeout')) {
  process.env.DATABASE_URL =
    urlBase + (urlBase.includes('?') ? '&' : '?') + 'pool_timeout=60&connect_timeout=30';
}

import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';

import * as ingresosServiceRaw from '../src/modules/ingresos/ingresos.service';
import * as produccionServiceRaw from '../src/modules/produccion/produccion.service';
import * as transferenciasServiceRaw from '../src/modules/transferencias/transferencias.service';
import * as turnosServiceRaw from '../src/modules/turnos/turnos.service';
import * as pedidosServiceRaw from '../src/modules/pedidos/pedidos.service';
import * as cajaServiceRaw from '../src/modules/caja/caja.service';
import * as stockServiceRaw from '../src/modules/stock/stock.service';
import { NOMBRE_POLLO_ENTERO, NOMBRE_POLLO_MARCADO } from '../src/lib/constantes';

/** ¿El error es un corte de conexión y no un problema de los datos? */
function esCorteDeConexion(e: unknown): boolean {
  const err = e as { code?: string; message?: string };
  if (['P1001', 'P1002', 'P1008', 'P1017', 'P2024'].includes(err?.code ?? '')) return true;
  return /Can't reach database server|Timed out fetching a new connection|Server has closed the connection|Connection reset|ECONNRESET|socket hang up/i.test(
    String(err?.message ?? ''),
  );
}

/**
 * Reintenta con espera creciente ante un corte de conexión. Un error de
 * negocio (stock insuficiente, turno ya activo) sale enseguida, sin reintentar:
 * ahí el problema son los datos, no la red.
 *
 * Cada unidad que se reintenta tiene que poder repetirse sin duplicar. Los
 * servicios trabajan dentro de una transacción, así que un fallo revierte todo
 * y volver a llamarlos es seguro.
 */
async function reintentar<T>(fn: () => Promise<T>, etiqueta: string, intentos = 6): Promise<T> {
  let ultimo: unknown;
  for (let i = 1; i <= intentos; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!esCorteDeConexion(e)) throw e;
      ultimo = e;
      if (i === intentos) break;
      const espera = Math.min(30_000, 2_000 * 2 ** (i - 1));
      console.log(`    … se cortó la base en ${etiqueta} (intento ${i}). Reintento en ${espera / 1000} s.`);
      await new Promise((r) => setTimeout(r, espera));
    }
  }
  throw ultimo;
}

/** Devuelve el módulo con todas sus funciones envueltas en `reintentar`. */
function conReintentos<T extends object>(modulo: T, nombre: string): T {
  const envuelto: Record<string, unknown> = {};
  for (const clave of Object.keys(modulo)) {
    const valor = (modulo as Record<string, unknown>)[clave];
    envuelto[clave] =
      typeof valor === 'function'
        ? (...args: unknown[]) =>
            reintentar(() => (valor as (...a: unknown[]) => Promise<unknown>)(...args), `${nombre}.${clave}`)
        : valor;
  }
  return envuelto as T;
}

/**
 * Envuelve una función propia. Todas las de acá abajo se pueden repetir sin
 * dejar basura: o solo leen, o hacen upsert, o escriben valores absolutos, o
 * son una sola sentencia atómica.
 */
function repetible<A extends unknown[], R>(fn: (...a: A) => Promise<R>, etiqueta: string) {
  return (...args: A) => reintentar(() => fn(...args), etiqueta);
}

const estirarTurno = repetible(_estirarTurno, 'estirarTurno');
const estirarProduccion = repetible(_estirarProduccion, 'estirarProduccion');
const insumosParaLote = repetible(_insumosParaLote, 'insumosParaLote');
const esperadosDeCierre = repetible(_esperadosDeCierre, 'esperadosDeCierre');
const totalDe = repetible(_totalDe, 'totalDe');
const cargarReferencias = repetible(_cargarReferencias, 'cargarReferencias');
const configurarAdmin = repetible(_configurarAdmin, 'configurarAdmin');
const cargarPlatosDelLocal = repetible(_cargarPlatosDelLocal, 'cargarPlatosDelLocal');
const resumen = repetible(_resumen, 'resumen');

const ingresosService = conReintentos(ingresosServiceRaw, 'ingresos');
const produccionService = conReintentos(produccionServiceRaw, 'produccion');
const transferenciasService = conReintentos(transferenciasServiceRaw, 'transferencias');
const turnosService = conReintentos(turnosServiceRaw, 'turnos');
const pedidosService = conReintentos(pedidosServiceRaw, 'pedidos');
const cajaService = conReintentos(cajaServiceRaw, 'caja');
const { obtenerStock } = conReintentos(stockServiceRaw, 'stock');

// ─────────────────────────────────────────────────────────────────────────────
// Utilidades
// ─────────────────────────────────────────────────────────────────────────────

const DIA = 24 * 60 * 60 * 1000;

/** Aleatorio reproducible: la misma corrida genera siempre el mismo set. */
let semilla = 20260823;
function rnd() {
  semilla = (semilla * 1664525 + 1013904223) % 4294967296;
  return semilla / 4294967296;
}
const entre = (min: number, max: number) => Math.floor(rnd() * (max - min + 1)) + min;
function elegir<T>(xs: readonly T[]): T {
  return xs[Math.floor(rnd() * xs.length)] as T;
}
const log = (msg: string) => console.log(msg);

/**
 * Corre hacia atrás todas las filas con fecha creadas desde `marca`.
 * Es la forma de repartir la historia sin tocar los services (que estampan
 * `new Date()`, y así deben quedar: es la firma horaria real de la operación).
 */
const TABLAS_CON_FECHA: [tabla: string, columnas: string[]][] = [
  ['movimientos_stock', ['fechaHora']],
  ['registros_auditoria', ['fechaHora']],
  ['alertas', ['fechaHora']],
  ['ingresos_mercaderia', ['fechaHora']],
  ['lotes_produccion', ['fechaHora']],
  ['transferencias', ['fechaHoraEnvio', 'fechaHoraRecepcion']],
  ['turnos', ['fechaApertura', 'fechaCierre']],
  ['arqueos', ['fechaHora']],
  ['pedidos', ['fechaCreacion', 'fechaCierre', 'fechaListoNoRetirado']],
  ['pagos', ['fechaHora']],
  ['atenciones', ['fechaHora']],
  ['gastos_caja', ['fechaHora']],
  ['retiros_caja', ['fechaHora']],
  ['eventos_marcado_pollo', ['fechaHora']],
  ['tickets_cocina', ['fechaHora']],
];

// Los 17 UPDATE van en UNA transacción: si se corta la conexión a mitad, un
// reintento volvería a restar el intervalo sobre las filas ya corregidas y las
// fechas quedarían al doble de distancia. Así, o se aplican todos o ninguno.
async function desplazar(marca: Date, milisegundos: number) {
  const segundos = Math.round(milisegundos / 1000);
  if (segundos <= 0) return;
  await reintentar(
    () =>
      prisma.$transaction(
        async (tx) => {
          for (const [tabla, columnas] of TABLAS_CON_FECHA) {
            for (const col of columnas) {
              await tx.$executeRawUnsafe(
                `UPDATE "${tabla}" SET "${col}" = "${col}" - make_interval(secs => $1) WHERE "${col}" >= $2`,
                segundos,
                marca,
              );
            }
          }
        },
        { maxWait: 20_000, timeout: 120_000 },
      ),
    'desplazar fechas',
  );
}

/**
 * Momento al que quedó desplazado el último bloque. Lo usan las funciones que
 * después reparten las filas dentro del día (ver `estirarProduccion`).
 */
let ultimoObjetivo = new Date();

/** Corre un bloque de operaciones y lo deja fechado `diasAtras` en el pasado. */
async function enElPasado<T>(diasAtras: number, horaDelDia: number, fn: () => Promise<T>): Promise<T> {
  const marca = new Date();
  const resultado = await fn();
  const ahora = new Date();
  const objetivo = new Date(ahora.getTime() - diasAtras * DIA);
  objetivo.setHours(horaDelDia, entre(0, 55), 0, 0);
  // Nunca hacia adelante: si el script corre temprano, la "jornada de hoy a
  // las 9" caería en el futuro y las fechas quedarían adelantadas.
  if (objetivo.getTime() > ahora.getTime()) objetivo.setTime(ahora.getTime());
  await desplazar(marca, ahora.getTime() - objetivo.getTime());
  ultimoObjetivo = objetivo;
  return resultado;
}

/**
 * El script corre un turno entero en dos segundos, así que sin esto los 18
 * pedidos quedan en el mismo instante y el reporte de cierres muestra turnos
 * que duraron un parpadeo. Acá se reparten las operaciones del turno a lo
 * largo de `horas` hacia atrás desde el cierre, en el orden en que ocurrieron.
 *
 * Corre DESPUÉS de `enElPasado` (si no, el desplazamiento se saltearía las
 * filas que ya quedaron antes de su marca) y después del cierre del turno, así
 * que no altera ningún arqueo: esos ya están calculados y guardados.
 */
async function _estirarTurno(turnoId: number, horas: number) {
  const turno = await prisma.turno.findUniqueOrThrow({ where: { id: turnoId } });
  if (!turno.fechaCierre) return;
  const cierre = turno.fechaCierre;
  const apertura = new Date(cierre.getTime() - horas * 60 * 60 * 1000);

  await prisma.turno.update({ where: { id: turnoId }, data: { fechaApertura: apertura } });
  await prisma.$executeRawUnsafe(
    `UPDATE "arqueos" SET "fechaHora" = CASE WHEN "momento" = 'APERTURA' THEN $2::timestamptz ELSE $3::timestamptz END
     WHERE "turnoId" = $1`,
    turnoId,
    apertura,
    cierre,
  );

  // Los pedidos se reparten parejo entre la apertura y el cierre, respetando
  // el orden real (el id es cronológico).
  await prisma.$executeRawUnsafe(
    `WITH n AS (
       SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () total
       FROM "pedidos" WHERE "turnoId" = $1
     )
     UPDATE "pedidos" p
     SET "fechaCreacion" = $2::timestamptz + ($3::timestamptz - $2::timestamptz) * (n.rn::float / (n.total + 1)),
         "fechaCierre" = CASE WHEN p."fechaCierre" IS NULL THEN NULL ELSE
           $2::timestamptz + ($3::timestamptz - $2::timestamptz) * (n.rn::float / (n.total + 1)) + interval '9 minutes' END,
         "fechaListoNoRetirado" = CASE WHEN p."fechaListoNoRetirado" IS NULL THEN NULL ELSE
           $2::timestamptz + ($3::timestamptz - $2::timestamptz) * (n.rn::float / (n.total + 1)) + interval '20 minutes' END
     FROM n WHERE n.id = p.id`,
    turnoId,
    apertura,
    cierre,
  );

  // Todo lo que cuelga del pedido sigue su fecha.
  await prisma.$executeRawUnsafe(
    `UPDATE "pagos" g SET "fechaHora" = COALESCE(p."fechaCierre", p."fechaCreacion")
     FROM "pedidos" p WHERE p.id = g."pedidoId" AND p."turnoId" = $1`,
    turnoId,
  );
  await prisma.$executeRawUnsafe(
    `UPDATE "movimientos_stock" m SET "fechaHora" = p."fechaCreacion"
     FROM "pedidos" p WHERE m."tipoOrigen" = 'Pedido' AND m."origenId" = p.id AND p."turnoId" = $1`,
    turnoId,
  );
  await prisma.$executeRawUnsafe(
    `UPDATE "tickets_cocina" t SET "fechaHora" = p."fechaCreacion"
     FROM "pedidos" p WHERE p.id = t."pedidoId" AND p."turnoId" = $1`,
    turnoId,
  );

  // Gastos, retiros, atenciones y marcados: repartidos dentro del mismo rango.
  for (const tabla of ['gastos_caja', 'retiros_caja', 'atenciones', 'eventos_marcado_pollo']) {
    await prisma.$executeRawUnsafe(
      `WITH n AS (
         SELECT id, row_number() OVER (ORDER BY id) rn, count(*) OVER () total
         FROM "${tabla}" WHERE "turnoId" = $1
       )
       UPDATE "${tabla}" x
       SET "fechaHora" = $2::timestamptz + ($3::timestamptz - $2::timestamptz) * (n.rn::float / (n.total + 1))
       FROM n WHERE n.id = x.id`,
      turnoId,
      apertura,
      cierre,
    );
  }
}

/**
 * Ídem para una jornada de producción: sin esto, el ingreso de mercadería y
 * los nueve lotes del día quedan todos a la misma hora. Se reparten desde la
 * hora del bloque hacia adelante, que es como pasa en la planta.
 */
async function _estirarProduccion(minutosEntreLotes = 35) {
  const desde = new Date(ultimoObjetivo.getTime() - 60 * 60 * 1000);
  const hasta = new Date(ultimoObjetivo.getTime() + 60 * 60 * 1000);
  await prisma.$executeRawUnsafe(
    `WITH n AS (
       SELECT id, row_number() OVER (ORDER BY id) - 1 rn
       FROM "lotes_produccion" WHERE "fechaHora" >= $1 AND "fechaHora" < $2
     )
     UPDATE "lotes_produccion" l
     SET "fechaHora" = $3::timestamptz + make_interval(mins => (n.rn * $4)::int)
     FROM n WHERE n.id = l.id`,
    desde,
    hasta,
    ultimoObjetivo,
    minutosEntreLotes,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Limpieza (solo lo transaccional — catálogo y usuarios quedan)
// ─────────────────────────────────────────────────────────────────────────────

const TABLAS_TRANSACCIONALES = [
  'impresiones_comandera',
  'tickets_cocina',
  'pagos',
  'items_pedido',
  'pedidos',
  'atenciones',
  'gastos_caja',
  'retiros_caja',
  'eventos_marcado_pollo',
  'arqueos',
  'bloqueos_turno',
  'claves_emergencia',
  'turnos',
  'lineas_transferencia',
  'transferencias',
  'insumos_usados',
  'lotes_produccion',
  'lineas_ingreso',
  'ingresos_mercaderia',
  'movimientos_stock',
  'alertas',
  'registros_auditoria',
  'configuraciones_stock_minimo',
];

async function limpiarTransaccional() {
  log('Borrando datos transaccionales (catálogo y usuarios se conservan)...');
  await reintentar(
    () =>
      prisma.$executeRawUnsafe(
        `TRUNCATE TABLE ${TABLAS_TRANSACCIONALES.map((t) => `"public"."${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
      ),
    'limpieza',
  );
  log('  listo.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Referencias (ids resueltos una sola vez)
// ─────────────────────────────────────────────────────────────────────────────

type Ref = Awaited<ReturnType<typeof cargarReferencias>>;

async function _cargarReferencias() {
  const sucursales = await prisma.sucursal.findMany();
  const produccion = sucursales.find((s) => s.tipo === 'PRODUCCION');
  const local1 = sucursales.find((s) => s.nombre === 'Local 1');
  const local2 = sucursales.find((s) => s.nombre === 'Local 2');
  if (!produccion || !local1 || !local2) {
    throw new Error('Faltan sucursales. Corré `npm run seed` antes que este script.');
  }

  const usuarios = await prisma.usuario.findMany();
  const porUsername = (u: string) => usuarios.find((x) => x.username === u);
  const primeroDeRol = (rol: string, sucursalId?: number) =>
    usuarios.find((x) => x.rol === (rol as never) && (sucursalId ? x.sucursalId === sucursalId : true));

  const admin = porUsername('admin') ?? primeroDeRol('ADMINISTRADOR');
  const opProduccion = porUsername('produccion') ?? primeroDeRol('PRODUCCION');
  const cajero1 = porUsername('cajero1') ?? primeroDeRol('CAJERO', local1.id);
  if (!admin || !opProduccion || !cajero1) {
    throw new Error(
      'Faltan usuarios (admin / produccion / cajero del Local 1). Corré el seed con SEED_DEMO=true.',
    );
  }

  // El Local 2 necesita su propio cajero: el backend valida contra la DB que
  // cada usuario opere en SU sucursal, así que el cajero del Local 1 no puede
  // vender ni recibir mercadería allá. Si no existe, se crea acá.
  let cajero2 = porUsername('cajero2') ?? primeroDeRol('CAJERO', local2.id);
  if (!cajero2 || cajero2.sucursalId !== local2.id) {
    const bcrypt = (await import('bcryptjs')).default;
    cajero2 = await prisma.usuario.upsert({
      where: { username: 'cajero2' },
      update: { sucursalId: local2.id, rol: 'CAJERO', activo: true },
      create: {
        nombre: 'Cajero Local 2',
        username: 'cajero2',
        passwordHash: await bcrypt.hash(process.env.CAJERO2_PASSWORD ?? 'cajero123', 10),
        rol: 'CAJERO',
        sucursalId: local2.id,
      },
    });
    log(`Se creó el usuario "cajero2" para el ${local2.nombre} (sin él no se puede vender ahí).`);
  }
  if (cajero1.sucursalId !== local1.id) {
    throw new Error(`El usuario "${cajero1.username}" no está asignado al ${local1.nombre}.`);
  }

  const productos = await prisma.producto.findMany();
  const porNombre = new Map(productos.map((p) => [p.nombre, p]));
  const P = (nombre: string) => {
    const p = porNombre.get(nombre);
    if (!p) throw new Error(`Producto "${nombre}" no existe. ¿Corrió el seed completo?`);
    return p;
  };

  const proveedores = await prisma.proveedor.findMany({
    where: { esProveedorSistema: false, esOtro: false, activo: true },
  });

  return { produccion, local1, local2, admin, opProduccion, cajero1, cajero2, P, proveedores };
}

// ─────────────────────────────────────────────────────────────────────────────
// Configuración de admin (recargos y stock mínimo)
// ─────────────────────────────────────────────────────────────────────────────

async function _configurarAdmin(ref: Ref) {
  log('Configurando recargos de tarjeta y stock mínimo...');

  const recargos = [
    { nombre: 'Débito (sin recargo)', medio: 'DEBITO' as const, porcentaje: 0 },
    { nombre: 'Crédito 1 pago', medio: 'CREDITO' as const, porcentaje: 8 },
    { nombre: 'Crédito 3 cuotas', medio: 'CREDITO' as const, porcentaje: 15 },
    { nombre: 'Naranja 6 cuotas', medio: 'CREDITO' as const, porcentaje: 25 },
  ];
  for (const r of recargos) {
    await prisma.recargoTarjeta.upsert({
      where: { medio_nombre: { medio: r.medio, nombre: r.nombre } },
      update: { porcentaje: new Prisma.Decimal(r.porcentaje), activo: true },
      create: { ...r, porcentaje: new Prisma.Decimal(r.porcentaje) },
    });
  }

  // Mínimos del Local 1 holgados: mañana no conviene que el pop-up de stock
  // mínimo salte en cada venta ("que le seque la cabeza al cajero" es la regla
  // real, pero en una demo tapa la pantalla). En el Local 2 quedan apretados a
  // propósito, para que el admin tenga alertas STOCK_MINIMO que mirar.
  //
  // Ojo con los números del Local 2: la alerta salta al CRUZAR el umbral
  // (antes ≥ mínimo, después < mínimo). Un mínimo puesto por encima del stock
  // que el local llega a tener nunca se cruza y no genera NADA — por eso están
  // calibrados apenas por debajo de lo que recibe en cada reparto.
  const minimos: [nombre: string, l1: number, l2: number][] = [
    ['Pollo a la leña (entero)', 8, 25],
    ['Empanada de pollo', 24, 70],
    ['Empanada de carne', 24, 70],
    ['Papas fritas grande', 10, 60],
    ['Papas fritas mediana', 10, 60],
    ['Milanesa de nalga', 10, 25],
    ['Gaseosa 500ml', 12, 60],
  ];
  for (const [nombre, l1, l2] of minimos) {
    for (const [sucursalId, minimo] of [
      [ref.local1.id, l1],
      [ref.local2.id, l2],
    ] as const) {
      await prisma.configuracionStockMinimo.upsert({
        where: { productoId_sucursalId: { productoId: ref.P(nombre).id, sucursalId } },
        update: { minimo: new Prisma.Decimal(minimo), activa: true },
        create: { productoId: ref.P(nombre).id, sucursalId, minimo: new Prisma.Decimal(minimo), activa: true },
      });
    }
  }
  log(`  ${recargos.length} recargos, ${minimos.length * 2} mínimos de stock.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// FLUJO 1 — Ingreso de materia prima
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compra típica de una jornada de producción. Cantidades calibradas contra el
 * volumen semanal real de la planilla del cliente (hoja VENTAS: 430 pollos,
 * 300 empanadas, 71 lomitos/hamburguesas por semana), con margen para que
 * ningún lote se quede sin insumo a mitad de camino.
 */
const COMPRA_JORNADA: [producto: string, cantidad: number][] = [
  ['Pollo entero fresco', 300],
  ['Nalga de pollo (kg)', 25],
  ['Pechuga de pollo (kg)', 8],
  ['Carne molida (kg)', 22],
  ['Lomo (kg)', 12],
  ['Carne de ternera (kg)', 8],
  ['Pan rallado (kg)', 6],
  ['Huevo', 120],
  ['Condimento milanesa (kg)', 1],
  ['Aceite (lt)', 25],
  ['Disco de empanada', 400],
  ['Cebolla (kg)', 20],
  ['Tomate (kg)', 12],
  ['Pimiento (kg)', 4],
  ['Verdeo (kg)', 2],
  ['Papa (kg)', 80],
];

/**
 * Registra el ingreso partiendo cada producto en DOS líneas: es lo que pasa en
 * la vida real (dos cajones, dos pesadas) y ejercita la regla de que cada
 * línea es una partida trazable independiente que NO se fusiona.
 * La pesada real difiere levemente del remito a propósito.
 */
async function ingresoDeJornada(ref: Ref, indice: number) {
  const proveedor = ref.proveedores[indice % ref.proveedores.length];
  if (!proveedor) throw new Error("No hay proveedores cargados. Corré `npm run seed`.");
  const lineas = COMPRA_JORNADA.flatMap(([nombre, total]) => {
    const primera = Math.round(total * 0.6 * 1000) / 1000;
    const segunda = Math.round((total - primera) * 1000) / 1000;
    return [primera, segunda].map((remito) => ({
      productoId: ref.P(nombre).id,
      cantidadSegunRemito: remito,
      // El remito casi nunca coincide con la balanza: −2% a +1%.
      cantidadRealPesada: Math.max(0.001, Math.round(remito * (0.98 + rnd() * 0.03) * 1000) / 1000),
    }));
  });

  const ingreso = await ingresosService.registrarIngreso({
    proveedorId: proveedor.id,
    lineas,
    usuarioId: ref.opProduccion.id,
  });
  log(`  Ingreso #${ingreso.id} — ${proveedor.nombre}, ${lineas.length} líneas.`);
  return ingreso;
}

// ─────────────────────────────────────────────────────────────────────────────
// FLUJO 2 — Producción
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Arma la lista de insumos de un lote a partir de la ficha ACTIVA y reparte
 * cada insumo entre las líneas de ingreso disponibles en orden FIFO — igual
 * que el reparto automático que hace el frontend de Producción.
 */
async function _insumosParaLote(ref: Ref, productoElaborado: string, unidades: number) {
  const producto = ref.P(productoElaborado);
  const ficha = await prisma.fichaTecnica.findUnique({
    where: { productoElaboradoId: producto.id },
    include: { versiones: { where: { activa: true }, include: { ingredientes: true } } },
  });
  const version = ficha?.versiones[0];
  if (!version) throw new Error(`"${productoElaborado}" no tiene ficha técnica activa.`);

  const insumos: { productoInsumoId: number; lineaIngresoOrigenId: number; cantidadUsada: number }[] = [];
  for (const ing of version.ingredientes) {
    let restante = new Prisma.Decimal(unidades).mul(ing.cantidadPorUnidadProducida);
    // Redondeo a 3 decimales: es la precisión de la columna de cantidades.
    restante = new Prisma.Decimal(restante.toFixed(3));
    if (restante.lessThanOrEqualTo(0)) continue;

    const lineas = await prisma.lineaIngreso.findMany({
      where: { productoId: ing.productoInsumoId, cantidadRestanteDisponible: { gt: 0 } },
      orderBy: { id: 'asc' },
    });
    for (const linea of lineas) {
      if (restante.lessThanOrEqualTo(0)) break;
      const toma = Prisma.Decimal.min(restante, linea.cantidadRestanteDisponible);
      const tomaNum = Number(toma.toFixed(3));
      if (tomaNum <= 0) continue;
      insumos.push({
        productoInsumoId: ing.productoInsumoId,
        lineaIngresoOrigenId: linea.id,
        cantidadUsada: tomaNum,
      });
      restante = restante.minus(tomaNum);
    }
    if (restante.greaterThan(0.0005)) {
      const nombre = (await prisma.producto.findUnique({ where: { id: ing.productoInsumoId } }))?.nombre;
      throw new Error(
        `Falta materia prima para producir ${unidades} × "${productoElaborado}": ` +
          `quedan ${restante.toString()} de "${nombre}" sin cubrir. Subí las cantidades de COMPRA_JORNADA.`,
      );
    }
  }
  return insumos;
}

/**
 * Abre y cierra un lote. `desvioPct` simula que el operario produjo menos (o
 * más) de lo que la ficha esperaba: con un desvío por encima del umbral de la
 * ficha se dispara la alerta DESVIO_PRODUCCION, que SOLO ve el administrador.
 */
async function producirLote(ref: Ref, productoElaborado: string, unidades: number, desvioPct = 0) {
  const insumos = await insumosParaLote(ref, productoElaborado, unidades);
  const lote = await produccionService.abrirLote({
    productoElaboradoId: ref.P(productoElaborado).id,
    insumos,
    usuarioId: ref.opProduccion.id,
  });
  const reales = Math.max(1, Math.round(unidades * (1 + desvioPct / 100)));
  await produccionService.cerrarLote({
    loteId: lote.id,
    unidadesProducidasReales: reales,
    desperdicioRealKg: Math.round(unidades * 0.01 * 100) / 100,
    usuarioId: ref.opProduccion.id,
  });
  log(`  Lote #${lote.id} — ${reales} × ${productoElaborado}${desvioPct ? ` (desvío ${desvioPct}%)` : ''}.`);
  return { loteId: lote.id, unidades: reales };
}

/** Qué se produce en una jornada normal. */
async function jornadaDeProduccion(ref: Ref, indice: number) {
  await ingresoDeJornada(ref, indice);
  const lotes: Record<string, number> = {};
  const plan: [producto: string, unidades: number, desvio: number][] = [
    ['Pollo a la leña (entero)', 220, 0],
    ['Empanada de pollo', 150, indice === 1 ? -18 : 0], // −18% > umbral 12% → alerta
    ['Empanada de carne', 150, 0],
    ['Milanesa de nalga', 60, indice === 2 ? -14 : 0], // −14% > umbral 10% → alerta
    ['Milanesa de ternera', 30, 0],
    ['Medallón de hamburguesa', 40, 0],
    ['Medallón de hamburlomo', 15, 0],
    ['Bife de lomo (porción)', 40, 0],
    ['Bife de pollo (porción)', 20, 0],
  ];
  for (const [producto, unidades, desvio] of plan) {
    const { unidades: reales } = await producirLote(ref, producto, unidades, desvio);
    lotes[producto] = reales;
  }
  return lotes;
}

// ─────────────────────────────────────────────────────────────────────────────
// FLUJO 3 — Transferencias a los locales
// ─────────────────────────────────────────────────────────────────────────────

/** Cuánto de cada producto producido va a cada local en una jornada. */
const REPARTO_JORNADA: [producto: string, local1: number, local2: number][] = [
  ['Pollo a la leña (entero)', 120, 95],
  ['Empanada de pollo', 70, 55],
  ['Empanada de carne', 70, 55],
  ['Milanesa de nalga', 26, 20],
  ['Milanesa de ternera', 16, 12],
  ['Medallón de hamburguesa', 22, 16],
  ['Medallón de hamburlomo', 8, 6],
  ['Bife de lomo (porción)', 22, 16],
  ['Bife de pollo (porción)', 11, 8],
];

/**
 * Envía y recibe. `modo` decide cómo termina la recepción:
 *  - 'ok'          → el receptor cuenta lo mismo, entra el stock.
 *  - 'discrepancia'→ el receptor cuenta de menos: la recepción queda trabada,
 *                    se alerta al admin y es ÉL quien cierra con la cantidad
 *                    declarada (el cajero ya no puede "confirmar igual").
 *  - 'pendiente'   → queda en PENDIENTE_RECEPCION para recibirla a mano.
 */
async function transferir(
  ref: Ref,
  destino: { id: number; nombre: string },
  lineas: [producto: string, cantidad: number][],
  modo: 'ok' | 'discrepancia' | 'pendiente' = 'ok',
) {
  const receptor = destino.id === ref.local1.id ? ref.cajero1 : ref.cajero2;
  const conStock: { productoId: number; cantidadEnviada: number }[] = [];
  for (const [nombre, cantidad] of lineas) {
    const disponible = await obtenerStock(ref.P(nombre).id, ref.produccion.id);
    const enviar = Math.min(cantidad, Math.floor(Number(disponible)));
    if (enviar > 0) conStock.push({ productoId: ref.P(nombre).id, cantidadEnviada: enviar });
  }
  if (conStock.length === 0) return null;

  const transferencia = await transferenciasService.generarTransferencia({
    sucursalDestinoId: destino.id,
    lineas: conStock,
    usuarioId: ref.opProduccion.id,
  });

  if (modo === 'pendiente') {
    log(`  Transferencia #${transferencia.id} → ${destino.nombre}: PENDIENTE (se recibe a mano).`);
    return transferencia;
  }

  if (modo === 'ok') {
    await transferenciasService.intentarRecepcion({
      transferenciaId: transferencia.id,
      lineasRecibidas: conStock.map((l) => ({ productoId: l.productoId, cantidadRecibida: l.cantidadEnviada })),
      usuarioId: receptor.id,
    });
    log(`  Transferencia #${transferencia.id} → ${destino.nombre}: recibida OK (${conStock.length} productos).`);
    return transferencia;
  }

  // Discrepancia: el receptor cuenta 2 unidades de menos en la primera línea.
  const recibidas = conStock.map((l, i) => ({
    productoId: l.productoId,
    cantidadRecibida: i === 0 ? Math.max(0, l.cantidadEnviada - 2) : l.cantidadEnviada,
  }));
  await transferenciasService.intentarRecepcion({
    transferenciaId: transferencia.id,
    lineasRecibidas: recibidas,
    usuarioId: receptor.id,
  });
  await transferenciasService.confirmarConDiscrepancia({
    transferenciaId: transferencia.id,
    lineasRecibidas: recibidas,
    usuarioId: ref.admin.id,
  });
  log(`  Transferencia #${transferencia.id} → ${destino.nombre}: cerrada CON DISCREPANCIA por el admin.`);
  return transferencia;
}

// ─────────────────────────────────────────────────────────────────────────────
// Stock de los platos que se arman en el LOCAL
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sandwiches, hamburguesas, lomitos, papas, ensaladas, tartas, postres y
 * bebidas no tienen ficha técnica ni son combos: el local los arma al momento.
 * Pero el POS igual exige stock del plato terminado para poder venderlo, y
 * ningún flujo del sistema lo genera (Producción solo produce lo que tiene
 * ficha).
 *
 * Se cargan entonces como AJUSTE de stock —el tipo de movimiento que existe
 * justamente para esto— con su registro de auditoría. Deliberadamente NO se
 * inventa un ingreso de mercadería falso: ensuciaría los reportes de compras
 * con proveedores que nunca vendieron estos platos.
 */
const PLATOS_DEL_LOCAL: [producto: string, cantidad: number][] = [
  ['Papas fritas grande', 220],
  ['Papas fritas mediana', 220],
  ['Papas fritas conito', 60],
  ['Ensalada Especial', 40],
  ['Ensalada Común', 40],
  ['Ensalada Rusa', 40],
  ['Sandwich mila simple', 40],
  ['Sandwich mila completo', 120],
  ['Milanesa con papas fritas', 60],
  ['Milanesa napolitana', 60],
  ['Bife de Lomo', 120],
  ['Bife de Pollo', 40],
  ['Hamburlomo', 40],
  ['Classic Burger simple', 30],
  ['Classic Burger doble', 25],
  ['Classic Burger triple', 20],
  ['Intense Burger simple', 25],
  ['Intense Burger doble', 20],
  ['Intense Burger triple', 15],
  ['Luxury Burger simple', 25],
  ['Luxury Burger doble', 20],
  ['Luxury Burger triple', 15],
  ['Topping extra (hamburguesa)', 80],
  ['Mayo casera (vasito)', 80],
  ['Aderezo extra (vasito)', 80],
  ['Pan casero', 50],
  ['Escabeche de pollo', 30],
  ['Postre', 60],
  ['Sorrentino Bondiola braseada', 25],
  ['Sorrentino Espinaca, mozzarella y parmesano', 25],
  ['Sorrentino Jamón y mozzarella', 25],
  ['Sorrentino Capresse', 25],
  ['Tarta Espinaca y mozzarella', 20],
  ['Tarta Jamón y mozzarella', 20],
  ['Tarta Pollo y calabaza', 20],
  ['Tarta Queso azul y cebolla caramelizada', 20],
  ['Gaseosa 500ml', 150],
];

async function _cargarPlatosDelLocal(ref: Ref, sucursalId: number, factor = 1) {
  await prisma.$transaction(async (tx) => {
    await tx.movimientoStock.createMany({
      data: PLATOS_DEL_LOCAL.map(([nombre, cantidad]) => ({
        productoId: ref.P(nombre).id,
        sucursalId,
        tipo: 'AJUSTE' as const,
        cantidad: new Prisma.Decimal(Math.round(cantidad * factor)),
        usuarioId: ref.admin.id,
        tipoOrigen: 'CargaDePrueba',
        origenId: 0,
      })),
    });
    await tx.registroAuditoria.create({
      data: {
        accion: 'AJUSTE_STOCK_CARGA_INICIAL',
        entidad: 'Sucursal',
        entidadId: sucursalId,
        usuarioId: ref.admin.id,
        datosNuevos: {
          motivo: 'Carga de stock de platos que se arman en el local (datos de prueba)',
          productos: PLATOS_DEL_LOCAL.length,
        },
      },
    });
  });
  log(`  Stock de ${PLATOS_DEL_LOCAL.length} platos armados cargado en sucursal ${sucursalId}.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// FLUJO 4 — Ventas
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Mezcla de venta REAL, tomada de la hoja "VENTAS" de la planilla del cliente
 * (semana completa). El peso es la cantidad vendida en esa semana, así el
 * ranking de "más vendidos" del POS y los reportes salen con la forma del
 * negocio de verdad y no con datos parejos e irreales.
 */
const MEZCLA_DE_VENTA: [producto: string, peso: number, cantidad: number][] = [
  ['Pollo c/Fritas Grandes', 190, 1],
  ['Pollo c/Fritas Medianas', 100, 1],
  ['1/2 Pollo c/Fritas Medianas', 90, 1],
  ['1/2 Pollo c/Fritas Grandes', 6, 1],
  ['Pollo a la leña (entero)', 62, 1],
  ['Pollo a la leña (medio)', 60, 1],
  ['Papas fritas grande', 11, 1],
  ['Papas fritas mediana', 11, 1],
  ['Papas fritas conito', 4, 1],
  // 15 docenas + 20 medias docenas por semana, repartidas entre los 2 sabores.
  ['Empanada de pollo', 8, 12],
  ['Empanada de carne', 7, 12],
  ['Empanada de pollo', 10, 6],
  ['Empanada de carne', 10, 6],
  ['Sandwich mila simple', 6, 1],
  ['Sandwich mila completo', 53, 1],
  ['Milanesa napolitana', 20, 1],
  ['Milanesa con papas fritas', 12, 1],
  ['Bife de Lomo', 60, 1],
  ['Bife de Pollo', 2, 1],
  ['Hamburlomo', 3, 1],
  ['Classic Burger simple', 3, 1],
  ['Classic Burger doble', 2, 1],
  ['Classic Burger triple', 1, 1],
  ['Ensalada Común', 6, 1],
  ['Ensalada Rusa', 4, 1],
  ['Gaseosa 500ml', 40, 1],
  ['Postre', 12, 1],
];

const RULETA_DE_VENTA = (() => {
  const acumulado: { producto: string; cantidad: number; hasta: number }[] = [];
  let total = 0;
  for (const [producto, peso, cantidad] of MEZCLA_DE_VENTA) {
    total += peso;
    acumulado.push({ producto, cantidad, hasta: total });
  }
  return { acumulado, total };
})();

function lineaDeVentaAlAzar() {
  const tiro = rnd() * RULETA_DE_VENTA.total;
  const encontrada = RULETA_DE_VENTA.acumulado.find((x) => tiro <= x.hasta) ?? RULETA_DE_VENTA.acumulado[0];
  if (!encontrada) throw new Error("MEZCLA_DE_VENTA está vacía.");
  return encontrada;
}

/**
 * Medios de pago con la proporción real del cliente: Mercado Pago ~61,5%,
 * efectivo ~38,5%, y una minoría con tarjeta (que ejercita el recargo).
 */
async function pagosPara(total: Prisma.Decimal) {
  const tiro = rnd();
  const monto = Number(total);
  if (tiro < 0.55) return [{ medio: 'MERCADO_PAGO' as const, monto }];
  if (tiro < 0.85) {
    // Efectivo: la mitad de las veces paga con un billete más grande y hay vuelto.
    const conVuelto = rnd() < 0.5;
    return [{ medio: 'EFECTIVO' as const, monto: conVuelto ? Math.ceil(monto / 5000) * 5000 : monto }];
  }
  if (tiro < 0.92) return [{ medio: 'DEBITO' as const, monto }];
  if (tiro < 0.97) return [{ medio: 'CREDITO' as const, monto, recargoPct: 8 }];
  // Pago mixto: una parte en efectivo y el resto por Mercado Pago.
  const enEfectivo = Math.round(monto * 0.4);
  return [
    { medio: 'EFECTIVO' as const, monto: enEfectivo },
    { medio: 'MERCADO_PAGO' as const, monto: monto - enEfectivo },
  ];
}

/** Total del pedido tal como quedó congelado en sus ítems. */
async function _totalDe(pedidoId: number) {
  const items = await prisma.itemDePedido.findMany({ where: { pedidoId } });
  return items.reduce((acc, i) => acc.plus(i.montoTotal), new Prisma.Decimal(0));
}

type ResultadoVenta = 'cobrado' | 'anulado' | 'perdido' | 'reasignado' | 'salteado';

/** Numera los tokens de idempotencia de los pedidos generados. */
let contadorPedidos = 0;

/**
 * Un pedido completo, de punta a punta. `desenlace` fuerza los caminos menos
 * frecuentes para que el admin tenga de todo en sus reportes.
 *
 * Los errores de stock se atrapan: en una corrida larga es esperable que algún
 * producto se agote, y no tiene sentido abortar toda la generación por eso.
 */
async function venderPedido(
  ref: Ref,
  cajero: { id: number },
  desenlace: 'normal' | 'anular' | 'no_retirado' | 'empleado' | 'socio' = 'normal',
): Promise<ResultadoVenta> {
  const cuantasLineas = rnd() < 0.55 ? 1 : rnd() < 0.85 ? 2 : 3;
  const items: { productoId: number; cantidad: number; aclaraciones?: string }[] = [];
  const vistos = new Set<number>();
  for (let i = 0; i < cuantasLineas; i++) {
    const linea = lineaDeVentaAlAzar();
    const productoId = ref.P(linea.producto).id;
    if (vistos.has(productoId)) continue;
    vistos.add(productoId);
    items.push({
      productoId,
      cantidad: linea.cantidad,
      aclaraciones: rnd() < 0.12 ? elegir(['sin sal', 'bien cocido', 'sin cebolla', 'aparte']) : undefined,
    });
  }
  if (items.length === 0) return 'salteado';

  try {
    const pedido = await pedidosService.confirmarPedido({
      usuarioId: cajero.id,
      tipo: rnd() < 0.75 ? 'PRESENCIAL' : 'A_RETIRAR',
      items,
      // Si se corta la conexión justo después del commit, el reintento
      // encuentra este token y devuelve el pedido que ya existe en vez de
      // duplicar la venta y el descuento de stock.
      tokenIdempotencia: `prueba-${++contadorPedidos}`,
      beneficiario: desenlace === 'empleado' ? 'EMPLEADO' : desenlace === 'socio' ? 'SOCIO' : undefined,
      socioBeneficiario: desenlace === 'socio' ? elegir(['ARIEL', 'ELIANA', 'EMA'] as const) : undefined,
      nombreCliente: rnd() < 0.3 ? elegir(['Marcela', 'Juan', 'Sofía', 'Rodrigo', 'Vero', 'Nico']) : undefined,
    });

    if (desenlace === 'anular') {
      await pedidosService.anularPedido({ pedidoId: pedido.id, usuarioId: cajero.id });
      return 'anulado';
    }

    await pedidosService.marcarListo(pedido.id, cajero.id);

    if (desenlace === 'no_retirado') {
      await pedidosService.marcarNoRetirado(pedido.id, cajero.id);
      if (rnd() < 0.5) {
        // Lo agarra otro cliente: pedido nuevo LISTO con los precios congelados
        // del original, sin volver a descontar stock.
        const nuevo = await pedidosService.reasignarPedido({ pedidoId: pedido.id, usuarioId: cajero.id });
        const total = await totalDe(nuevo.id);
        await pedidosService.cobrarPedido({
          pedidoId: nuevo.id,
          pagos: await pagosPara(total),
          usuarioId: cajero.id,
        });
        return 'reasignado';
      }
      await pedidosService.marcarPerdido({ pedidoId: pedido.id, usuarioId: cajero.id });
      return 'perdido';
    }

    const total = await totalDe(pedido.id);
    await pedidosService.cobrarPedido({
      pedidoId: pedido.id,
      // Retiro de socio: total 0, se cierra sin cobro y sin generar ningún Pago
      // (si generara uno, ensuciaría el arqueo de caja).
      pagos: total.isZero() ? [] : await pagosPara(total),
      usuarioId: cajero.id,
    });
    return 'cobrado';
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    log(`    (pedido salteado: ${msg})`);
    return 'salteado';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FLUJO 5 — Turnos de caja
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Recalcula lo que el sistema va a esperar en el arqueo de cierre, con las
 * mismas cuentas que `cerrarTurno`. Sirve para cerrar cuadrado (o para
 * desviarse a propósito y generar la alerta de discrepancia).
 */
async function _esperadosDeCierre(ref: Ref, turnoId: number, sucursalId: number) {
  const turno = await prisma.turno.findUniqueOrThrow({ where: { id: turnoId }, include: { arqueos: true } });
  const apertura = (tipo: 'EFECTIVO' | 'POLLOS_MARCADOS') =>
    turno.arqueos.find((a) => a.momento === 'APERTURA' && a.tipo === tipo)?.valorContado ?? new Prisma.Decimal(0);

  const [pagos, gastos, retiros] = await Promise.all([
    prisma.pago.aggregate({
      where: { medio: 'EFECTIVO', pedido: { turnoId, estado: { not: 'ANULADO' } } },
      _sum: { monto: true },
    }),
    prisma.gastoDeCaja.aggregate({ where: { turnoId, medio: 'EFECTIVO' }, _sum: { monto: true } }),
    prisma.retiroDeCaja.aggregate({ where: { turnoId, medio: 'EFECTIVO' }, _sum: { monto: true } }),
  ]);
  const efectivo = apertura('EFECTIVO')
    .plus(pagos._sum.monto ?? 0)
    .minus(gastos._sum.monto ?? 0)
    .minus(retiros._sum.monto ?? 0);

  const marcado = await prisma.producto.findUnique({ where: { nombre: NOMBRE_POLLO_MARCADO } });
  const neto = marcado
    ? await prisma.movimientoStock.aggregate({
        where: { productoId: marcado.id, sucursalId, fechaHora: { gte: turno.fechaApertura } },
        _sum: { cantidad: true },
      })
    : { _sum: { cantidad: null } };
  const pollos = apertura('POLLOS_MARCADOS').plus(neto._sum.cantidad ?? 0);

  return { efectivo, pollos };
}

interface OpcionesTurno {
  /** Cuántos pedidos vende el turno. */
  pedidos: number;
  /** Falta o sobra plata en el arqueo de cierre (genera DISCREPANCIA_CAJA). */
  diferenciaCierre?: number;
  /** Apertura con conteo equivocado → turno BLOQUEADO + desbloqueo del admin. */
  bloquearApertura?: boolean;
  /** Cierra dejando la caja en 0 y sin pollos en la parrilla. */
  dejarEnCero?: boolean;
}

/**
 * Un turno completo: apertura ciega, marcado de pollos, ventas, gastos,
 * retiros, atenciones, mermas y cierre ciego.
 */
async function correrTurno(
  ref: Ref,
  sucursal: { id: number; nombre: string },
  cajero: { id: number; username: string },
  opciones: OpcionesTurno,
) {
  // Apertura: se cuenta lo que dejó el cierre anterior. Si no coincide, el
  // turno queda BLOQUEADO y solo el admin lo libera.
  const ultimo = await reintentar(
    () =>
      prisma.turno.findFirst({
        where: { sucursalId: sucursal.id, estado: 'CERRADO' },
        orderBy: { fechaCierre: 'desc' },
        include: { arqueos: true },
      }),
    'último turno cerrado',
  );
  const cierreAnterior = (tipo: 'EFECTIVO' | 'POLLOS_MARCADOS') =>
    Number(ultimo?.arqueos.find((a) => a.momento === 'CIERRE' && a.tipo === tipo)?.valorContado ?? 0);

  const desvio = opciones.bloquearApertura ? -3000 : 0;
  const turno = await turnosService.abrirTurno({
    usuarioId: cajero.id,
    conteoEfectivo: Math.max(0, cierreAnterior('EFECTIVO') + desvio),
    conteoPollosMarcados: cierreAnterior('POLLOS_MARCADOS'),
  });

  if (opciones.bloquearApertura) {
    await turnosService.desbloquearRemoto({ turnoId: turno.id, usuarioAdminId: ref.admin.id });
    log(`  Turno #${turno.id} (${sucursal.nombre}) — BLOQUEADO por diferencia y desbloqueado por el admin.`);
  }

  // Pollos a la parrilla. Se marca lo que haya disponible: nunca de más, que
  // dejaría stock negativo (el sistema lo impide, pero acá evitamos el error).
  const fresco = await obtenerStock(ref.P(NOMBRE_POLLO_ENTERO).id, sucursal.id);
  const aMarcar = Math.min(38, Math.floor(Number(fresco)));
  if (aMarcar > 0) {
    await cajaService.marcarPollos({ usuarioId: cajero.id, cantidad: Math.ceil(aMarcar * 0.7) });
  }

  const conteo: Record<ResultadoVenta, number> = {
    cobrado: 0,
    anulado: 0,
    perdido: 0,
    reasignado: 0,
    salteado: 0,
  };
  for (let i = 0; i < opciones.pedidos; i++) {
    // A mitad del turno se tira otra tanda de pollos a la parrilla.
    if (i === Math.floor(opciones.pedidos / 2) && aMarcar > 0) {
      const disponible = Math.floor(Number(await obtenerStock(ref.P(NOMBRE_POLLO_ENTERO).id, sucursal.id)));
      if (disponible > 0) {
        await cajaService.marcarPollos({ usuarioId: cajero.id, cantidad: Math.min(15, disponible) });
      }
    }
    const t = rnd();
    const desenlace =
      t < 0.04 ? 'anular' : t < 0.09 ? 'no_retirado' : t < 0.12 ? 'empleado' : t < 0.135 ? 'socio' : 'normal';
    conteo[await venderPedido(ref, cajero, desenlace)]++;
  }

  // Atención / regalía: descuenta stock igual que una venta pero no genera Pago.
  if (rnd() < 0.6) {
    try {
      await cajaService.registrarAtencion({
        usuarioId: cajero.id,
        productoId: ref.P(elegir(['Gaseosa 500ml', 'Postre', 'Papas fritas conito'])).id,
        cantidad: 1,
        motivoCodigo: elegir(['CLIENTE_FRECUENTE', 'DEMORA', 'ERROR_DEL_LOCAL', 'CORTESIA']),
      });
    } catch { /* sin stock: no vale la pena abortar el turno por una regalía */ }
  }

  // Merma y retorno a producción. El retorno crea la LineaIngreso sintética
  // del proveedor "Retorno interno", que es lo que impide que la cadena de
  // trazabilidad se corte cuando un producto vuelve del local a la planta.
  if (rnd() < 0.5) {
    try {
      await cajaService.registrarCostoCero({
        usuarioId: cajero.id,
        productoId: ref.P('Papas fritas grande').id,
        cantidad: entre(1, 3),
        tipo: 'DESPERDICIO_QUEMADO',
        motivo: 'Se quemaron en la freidora',
      });
    } catch { /* ídem */ }
  }
  if (rnd() < 0.4) {
    try {
      await cajaService.registrarCostoCero({
        usuarioId: cajero.id,
        productoId: ref.P(elegir(['Milanesa de nalga', 'Empanada de pollo'])).id,
        cantidad: entre(2, 6),
        tipo: 'RETORNO_A_PRODUCCION',
        motivo: 'Sobrante que vuelve a producción',
      });
    } catch { /* ídem */ }
  }

  // Gastos del turno.
  for (let i = 0; i < entre(1, 3); i++) {
    const categoria = elegir(['PAPAS', 'LEÑA/CARBON', 'LIMPIEZA', 'BEBIDAS', 'VERDULERIA', 'CONDIMENTOS'] as const);
    await cajaService.registrarGasto({
      usuarioId: cajero.id,
      monto: entre(4, 40) * 1000,
      medio: rnd() < 0.8 ? 'EFECTIVO' : 'MERCADO_PAGO',
      categoria,
    });
  }

  // Retiro de un socio.
  if (rnd() < 0.7) {
    const { efectivo } = await esperadosDeCierre(ref, turno.id, sucursal.id);
    const tope = Math.floor(Number(efectivo) * 0.5);
    if (tope > 10000) {
      await cajaService.registrarRetiro({
        usuarioId: cajero.id,
        monto: Math.round(tope / 10000) * 10000,
        medio: 'EFECTIVO',
        socio: elegir(['ARIEL', 'ELIANA', 'EMA'] as const),
      });
    }
  }

  // Cierre en cero: se retira toda la plata y vuelven a producción los pollos
  // que quedaron marcados. Así el próximo turno abre contando 0 y 0.
  if (opciones.dejarEnCero) {
    const { efectivo, pollos } = await esperadosDeCierre(ref, turno.id, sucursal.id);
    if (efectivo.greaterThan(0)) {
      await cajaService.registrarRetiro({
        usuarioId: cajero.id,
        monto: Number(efectivo),
        medio: 'EFECTIVO',
        socio: 'ARIEL',
      });
    }
    if (pollos.greaterThan(0)) {
      await cajaService.registrarCostoCero({
        usuarioId: cajero.id,
        productoId: ref.P(NOMBRE_POLLO_MARCADO).id,
        cantidad: Number(pollos),
        tipo: 'RETORNO_A_PRODUCCION',
        motivo: 'Pollos de la parrilla que vuelven a producción al cierre',
      });
    }
  }

  const { efectivo, pollos } = await esperadosDeCierre(ref, turno.id, sucursal.id);
  await turnosService.cerrarTurno({
    usuarioId: cajero.id,
    conteoEfectivo: Number(efectivo) + (opciones.diferenciaCierre ?? 0),
    conteoPollosMarcados: Number(pollos),
  });

  log(
    `  Turno #${turno.id} (${sucursal.nombre}, ${cajero.username}) cerrado — ` +
      `${conteo.cobrado} cobrados, ${conteo.anulado} anulados, ${conteo.perdido} perdidos, ` +
      `${conteo.reasignado} reasignados${conteo.salteado ? `, ${conteo.salteado} salteados` : ''}` +
      `${opciones.diferenciaCierre ? ` — diferencia de caja $${opciones.diferenciaCierre}` : ''}.`,
  );
  return turno.id;
}

// ─────────────────────────────────────────────────────────────────────────────
// Orquestación
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Calendario de los 15 turnos de historia. El Local 1 cierra ÚLTIMO y en cero:
 * es el local donde se hace la prueba, y así mañana el arqueo de apertura
 * cuadra cargando 0 y 0.
 */
interface TurnoPlanificado extends OpcionesTurno {
  dia: number;
  hora: number;
  local: 1 | 2;
}

const CALENDARIO: TurnoPlanificado[] = [
  { dia: 14, hora: 12, local: 1, pedidos: 16 },
  { dia: 13, hora: 20, local: 2, pedidos: 18 },
  { dia: 12, hora: 12, local: 1, pedidos: 15 },
  { dia: 11, hora: 20, local: 2, pedidos: 20, diferenciaCierre: -4500 },
  { dia: 10, hora: 13, local: 1, pedidos: 19 },
  { dia: 9, hora: 20, local: 2, pedidos: 17 },
  { dia: 8, hora: 12, local: 1, pedidos: 16 },
  { dia: 7, hora: 21, local: 2, pedidos: 24, bloquearApertura: true },
  { dia: 6, hora: 13, local: 1, pedidos: 21 },
  { dia: 5, hora: 20, local: 2, pedidos: 18 },
  { dia: 4, hora: 12, local: 1, pedidos: 17, diferenciaCierre: 2000 },
  { dia: 3, hora: 20, local: 2, pedidos: 19 },
  { dia: 2, hora: 13, local: 1, pedidos: 16 },
  { dia: 2, hora: 21, local: 2, pedidos: 22 },
  // Último turno del Local 1: cierra con la caja vacía y la parrilla sin pollos.
  { dia: 1, hora: 20, local: 1, pedidos: 18, dejarEnCero: true },
];

/** En qué días hay jornada de producción con reparto a los dos locales. */
const DIAS_DE_PRODUCCION = [14, 9, 4];

async function generar(ref: Ref) {
  await configurarAdmin(ref);

  log('\n── Stock inicial de los platos que se arman en el local ──');
  await enElPasado(14, 8, async () => {
    await cargarPlatosDelLocal(ref, ref.local1.id);
    await cargarPlatosDelLocal(ref, ref.local2.id, 0.6);
  });

  let jornada = 0;
  for (const t of CALENDARIO) {
    if (DIAS_DE_PRODUCCION.includes(t.dia)) {
      const indice = jornada++;
      log(`\n── Producción — hace ${t.dia} días ──`);
      await enElPasado(t.dia, 7, async () => {
        await jornadaDeProduccion(ref, indice);
        await transferir(
          ref,
          ref.local1,
          REPARTO_JORNADA.map(([p, l1]) => [p, l1] as [string, number]),
        );
        await transferir(
          ref,
          ref.local2,
          REPARTO_JORNADA.map(([p, , l2]) => [p, l2] as [string, number]),
          // Una de las tres jornadas llega al Local 2 con faltante: deja la
          // alerta de discrepancia y el cierre hecho por el admin.
          indice === 1 ? 'discrepancia' : 'ok',
        );
        // Refuerzo de platos armados, si no el local se queda sin sandwiches.
        if (indice > 0) {
          await cargarPlatosDelLocal(ref, ref.local1.id, 0.5);
          await cargarPlatosDelLocal(ref, ref.local2.id, 0.25);
        }
      });
      // Los nueve lotes del día no salen todos a la misma hora.
      await estirarProduccion();
    }

    const sucursal = t.local === 1 ? ref.local1 : ref.local2;
    const cajero = t.local === 1 ? ref.cajero1 : ref.cajero2;
    log(`\n── Turno ${sucursal.nombre} — hace ${t.dia} días ──`);
    const turnoId = await enElPasado(t.dia, t.hora, () => correrTurno(ref, sucursal, cajero, t));
    // El turno corrió en dos segundos: se reparte a lo largo de 5 horas.
    await estirarTurno(turnoId, 5);
  }

  // ── Carga de HOY: lo que va a estar disponible mañana en el mostrador ──
  // Se fecha a las 9 de la mañana de hoy: es la jornada de producción que
  // dejó la mercadería lista para el turno de mañana.
  log('\n── Jornada de hoy: carga para la prueba de mañana ──');
  await enElPasado(0, 9, () => cargaDeHoy(ref, jornada));
  await estirarProduccion();
}

async function cargaDeHoy(ref: Ref, jornada: number) {
  await ingresoDeJornada(ref, jornada);
  for (const [producto, unidades] of [
    ['Pollo a la leña (entero)', 200],
    ['Empanada de pollo', 200],
    ['Empanada de carne', 200],
    ['Milanesa de nalga', 80],
    ['Milanesa de ternera', 40],
    ['Medallón de hamburguesa', 50],
    ['Medallón de hamburlomo', 20],
    ['Bife de lomo (porción)', 40],
    ['Bife de pollo (porción)', 25],
  ] as [string, number][]) {
    await producirLote(ref, producto, unidades);
  }

  // Reparto principal, ya recibido: es el stock con el que se abre mañana.
  await transferir(ref, ref.local1, [
    ['Pollo a la leña (entero)', 90],
    ['Empanada de pollo', 120],
    ['Empanada de carne', 120],
    ['Milanesa de nalga', 50],
    ['Milanesa de ternera', 25],
    ['Medallón de hamburguesa', 30],
    ['Medallón de hamburlomo', 12],
    ['Bife de lomo (porción)', 25],
    ['Bife de pollo (porción)', 15],
  ]);
  await transferir(ref, ref.local2, [
    ['Pollo a la leña (entero)', 60],
    ['Empanada de pollo', 60],
    ['Empanada de carne', 60],
    ['Milanesa de nalga', 25],
  ]);
  await cargarPlatosDelLocal(ref, ref.local1.id);
  await cargarPlatosDelLocal(ref, ref.local2.id, 0.5);

  // Dos remitos SIN recibir, para probar mañana el conteo ciego de recepción
  // (el local nunca ve cuánto mandó producción).
  await transferir(ref, ref.local1, [['Pollo a la leña (entero)', 20], ['Empanada de pollo', 36]], 'pendiente');
  await transferir(ref, ref.local1, [['Milanesa de nalga', 12], ['Bife de lomo (porción)', 8]], 'pendiente');
}

// ─────────────────────────────────────────────────────────────────────────────
// Resumen final
// ─────────────────────────────────────────────────────────────────────────────

async function _resumen(ref: Ref) {
  const stockDe = async (sucursalId: number) => {
    const filas = await prisma.movimientoStock.groupBy({
      by: ['productoId'],
      where: { sucursalId },
      _sum: { cantidad: true },
    });
    const productos = await prisma.producto.findMany({
      where: { id: { in: filas.map((f) => f.productoId) } },
      select: { id: true, nombre: true },
    });
    const nombre = new Map(productos.map((p) => [p.id, p.nombre]));
    return filas
      .map((f) => ({ producto: nombre.get(f.productoId) ?? '?', cantidad: Number(f._sum.cantidad ?? 0) }))
      .filter((f) => f.cantidad !== 0)
      .sort((a, b) => a.producto.localeCompare(b.producto));
  };

  const [pedidos, turnos, alertas, mov, lotes, ingresos, transf, pendientes, gastos, retiros, atenciones] =
    await Promise.all([
      prisma.pedido.count(),
      prisma.turno.count(),
      prisma.alerta.groupBy({ by: ['tipo'], _count: { _all: true } }),
      prisma.movimientoStock.count(),
      prisma.loteDeProduccion.count(),
      prisma.ingresoMercaderia.count(),
      prisma.transferencia.count(),
      prisma.transferencia.count({ where: { estado: 'PENDIENTE_RECEPCION' } }),
      prisma.gastoDeCaja.count(),
      prisma.retiroDeCaja.count(),
      prisma.atencion.count(),
    ]);
  const turnoActivo = await prisma.turno.findFirst({
    where: { sucursalId: ref.local1.id, estado: { in: ['ABIERTO', 'BLOQUEADO'] } },
  });
  const ultimoCierre = await prisma.turno.findFirst({
    where: { sucursalId: ref.local1.id, estado: 'CERRADO' },
    orderBy: { fechaCierre: 'desc' },
    include: { arqueos: { where: { momento: 'CIERRE' } } },
  });

  log('\n════════════════════════════════════════════════════════════');
  log('  DATOS DE PRUEBA GENERADOS');
  log('════════════════════════════════════════════════════════════');
  log(`  Pedidos: ${pedidos} · Turnos: ${turnos} · Movimientos de stock: ${mov}`);
  log(`  Ingresos: ${ingresos} · Lotes: ${lotes} · Transferencias: ${transf} (${pendientes} sin recibir)`);
  log(`  Gastos: ${gastos} · Retiros: ${retiros} · Atenciones: ${atenciones}`);
  log(`  Alertas: ${alertas.map((a) => `${a.tipo} ${a._count._all}`).join(' · ') || 'ninguna'}`);

  log('\n  ── LOCAL 1 (donde se hace la prueba) ──');
  log(`  Turno activo: ${turnoActivo ? `#${turnoActivo.id} ${turnoActivo.estado} (¡debería no haber!)` : 'ninguno ✔'}`);
  for (const a of ultimoCierre?.arqueos ?? []) {
    log(`  Último cierre — ${a.tipo}: contado ${a.valorContado.toString()}`);
  }
  log('\n  Stock disponible en Local 1:');
  for (const s of await stockDe(ref.local1.id)) {
    log(`    ${s.cantidad.toString().padStart(8)}  ${s.producto}`);
  }

  log('\n  MAÑANA, PARA ABRIR CAJA EN EL LOCAL 1:');
  log('    Efectivo contado ....... 0');
  log('    Pollos marcados ........ 0');
  log('    (el arqueo ciego cuadra y el turno abre sin bloquearse)');
  log('════════════════════════════════════════════════════════════\n');
}

// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const soloLimpiar = args.includes('--solo-limpiar');
  if (soloLimpiar || args.includes('--limpiar')) await limpiarTransaccional();
  if (soloLimpiar) return;

  const ref = await cargarReferencias();
  log(`Base: ${ref.produccion.nombre} + ${ref.local1.nombre} + ${ref.local2.nombre}`);
  log(`Usuarios: admin=${ref.admin.username} produccion=${ref.opProduccion.username} ` +
      `local1=${ref.cajero1.username} local2=${ref.cajero2.username}\n`);

  const inicio = Date.now();
  await generar(ref);
  await resumen(ref);
  log(`Tardó ${Math.round((Date.now() - inicio) / 1000)} s.`);
}

main()
  .catch((e) => {
    console.error('\nFalló la generación:\n', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
