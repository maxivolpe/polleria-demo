# Sistema de gestión para una pollería

[![Tests](https://github.com/maxivolpe/polleria-demo/actions/workflows/tests.yml/badge.svg)](https://github.com/maxivolpe/polleria-demo/actions/workflows/tests.yml)

Sistema web para una pollería de Córdoba con **una planta de producción y dos locales de venta**.
Reemplaza el papel y las planillas de Excel: producción con fichas técnicas, stock por sucursal,
transferencias entre locales, punto de venta, caja con arqueo ciego, turnos, reportes y auditoría.

> **Demo:** https://polleria-demo-qaj9.onrender.com — datos ficticios que se regeneran todas las noches.
> El servidor gratuito se duerme sin uso: la primera carga puede tardar hasta un minuto.
> En el login hay botones para entrar con cada rol (admin, socio, encargado, cajero, producción).

**Estado:** lo hicimos en un equipo de 3 para un cliente real. Los dueños lo probaron en el local;
**no llegó a producción**. Este repo es una copia para portfolio: se sacó la marca del negocio y se
agregó un modo demo. El desarrollo original sigue en el repo del equipo.

## Qué resuelve

| Módulo | Qué hace |
|---|---|
| **Producción + stock + transferencias** | Producción por lotes con fichas técnicas versionadas, consumo de materia prima, stock por sucursal, envíos de la planta a los locales con confirmación de recepción. |
| **POS + caja + turnos** | Pedidos de mostrador, teléfono y delivery; pagos combinados con vuelto automático; apertura y cierre de turno con arqueo ciego; retiros, gastos y mermas. |
| **Reportes + dashboard** | Ventas por medio de pago y por producto, stock mínimo con alertas, auditoría de cada operación sensible. |

Cinco roles con permisos distintos (administrador, socio, encargado, cajero, producción). El
frontend es una **PWA** pensada para usarse en el celular del cajero y de producción.

## Stack

- **Backend:** Node.js 22, TypeScript, Fastify 5, Prisma 6, PostgreSQL, Socket.IO, Zod, JWT con refresh en cookie.
- **Frontend:** React, TypeScript, Vite, Tailwind CSS, PWA.
- **Tests:** Vitest — **333 tests** (unitarios + integración contra Postgres real), corren en CI en cada push.
- **Infra de la demo:** Render (API + frontend estático), Neon (Postgres), GitHub Actions.

## Cosas que vale la pena mirar

- **Concurrencia de verdad, con tests que la prueban.** `tests/integration/carreras-y-vectores.test.ts`
  dispara requests en paralelo: doble click en confirmar un pedido (idempotencia por token),
  cobrar dos veces el mismo pedido, anularlo dos veces. Ese test destapó un cobro doble: el guard
  estaba como `NOT EXISTS` dentro del `WHERE` de un `UPDATE`, que en READ COMMITTED no ve la fila
  que commiteó la otra transacción. Se corrigió tomando el lock de la fila (`SELECT … FOR UPDATE`)
  antes de chequear. Detalle en el commit "Corrige el cobro doble de un pedido en paralelo".
- **Datos de prueba que pasan por el código real.** `prisma/datos-prueba.ts` genera dos semanas de
  operación (≈280 pedidos, 15 turnos, ~1.500 movimientos de stock) llamando a los mismos services que
  usa la app. Si un flujo está roto, el generador se rompe.
- **Desarrollo con IA, documentado.** Trabajamos con Claude Code. [`CLAUDE.md`](CLAUDE.md) es el
  documento maestro que lee el agente antes de tocar código: reglas de negocio validadas con el
  cliente, modelo de datos, reglas de implementación y decisiones abiertas. Los commits que hizo el
  agente quedan con autor `Claude` en el historial, y cada módulo pasó por una auditoría de código
  antes de integrarse.

## Equipo

Facundo Brusco, Pedro y Máximo Volpe.

Lo que hizo Máximo (según el historial de commits):

- Backend del módulo 1: producción, stock y transferencias, y el modelo de datos en Prisma.
- Frontend del módulo 2: punto de venta, caja y turnos.
- Correcciones de la auditoría del módulo 2: carreras en pagos y anulaciones, creación de pedidos idempotente.
- Generador de datos de prueba y guion de la prueba presencial con los dueños.
- En esta copia: el fix del cobro doble, el modo demo y la regeneración nocturna.

## Correr en local

Requisitos: Node 22 y un PostgreSQL (local o Neon).

```bash
cp .env.example .env          # completar DATABASE_URL y DATABASE_URL_TEST
npm install
npx prisma migrate deploy
npm run seed                  # catálogo, precios, fichas y usuarios de prueba
npm run datos-prueba          # opcional: dos semanas de operación simulada
npm run dev                   # API en :3000
```

```bash
cd frontend && npm install && npm run dev   # http://localhost:5173 (proxea /api al backend)
```

Usuarios del seed (solo desarrollo y demo):

| usuario | contraseña | rol |
|---|---|---|
| `admin` | `admin123` | ADMINISTRADOR |
| `ariel` | `socio123` | SOCIO |
| `encargado` | `encargado123` | ENCARGADO |
| `cajero` | `cajero123` | CAJERO |
| `produccion` | `produccion123` | PRODUCCION |

## Tests

```bash
npx prisma migrate deploy   # también contra DATABASE_URL_TEST: cada base tiene su propio historial
npm test                    # suite completa
npm run test:unit           # solo unitarios, sin base
```

Los tests de integración **borran** la base de `DATABASE_URL_TEST` antes de cada archivo. Nunca la
apuntes a una base con datos que te importen.

## Demo y despliegue

Ver [DEMO.md](DEMO.md): cómo está armada la demo, cómo se regenera y cómo desplegarla gratis.
El despliegue de producción original está en [DEPLOY.md](DEPLOY.md).

## Estructura

```
prisma/              schema, migraciones, seed y generador de datos de prueba
src/modules/         backend: un módulo por dominio (pedidos, caja, stock, producción, …)
frontend/            React (PWA)
tests/               unit/ e integration/
agente-impresion/    agente que corre en la PC del local e imprime en las comanderas
```
