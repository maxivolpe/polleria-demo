# Demo pública

Cómo está armada la demo, por qué, y cómo desplegarla gratis paso a paso.

## Cómo funciona

| Pieza | Dónde | Plan |
|---|---|---|
| Base de datos | Neon (PostgreSQL) | gratis, no se borra sola |
| API (Fastify) | Render, web service | gratis, se duerme tras ~15 min sin uso |
| Frontend (React) | Render, static site | gratis, siempre disponible |
| Regeneración de datos | GitHub Actions | gratis en repos públicos |

**Modo demo (`MODO_DEMO=true`).** Es el mismo sistema que en producción (auth, roles,
validaciones, CORS) con dos diferencias: no hace falta Cloudflare R2, y **subir fotos de remito
está deshabilitado**, porque en una URL pública cualquiera podría subir archivos y servirlos desde
el dominio de la demo.

**Botones de acceso rápido.** El frontend se construye con `VITE_MOSTRAR_DEMO=true`, así el login
muestra un botón por rol. Las contraseñas quedan en el bundle: está bien **solo** porque los datos
son ficticios. Nunca actives esa variable en una instalación real.

**Regeneración nocturna** (`.github/workflows/regenerar-demo.yml`). Todas las noches:

1. Levanta un Postgres vacío dentro del runner de GitHub.
2. Aplica las migraciones, corre el seed y el generador de datos de prueba (~20 s en local; contra
   Neon tardaría más de una hora por la latencia).
3. Hace `pg_dump` y lo vuelca entero sobre la base de la demo, en una sola transacción.

Resultado: las fechas siempre son "las últimas dos semanas", el esquema siempre coincide con el
código, y cualquier cosa que un visitante haya cambiado desaparece.

## Desplegar desde cero (~20 minutos)

### 1. Base en Neon

1. Crear cuenta en [neon.tech](https://neon.tech) y un proyecto (región: `AWS US East 1`, cerca de
   Render Virginia/Ohio).
2. En **Connection details** copiar **dos** connection strings:
   - **Pooled** (el host dice `-pooler`): lo usa la API.
   - **Direct** (sin `-pooler`): lo usa la regeneración nocturna (`pg_dump`/`psql` no van bien por
     el pooler).

### 2. Cargar la base por primera vez

En GitHub → el repo → **Settings → Secrets and variables → Actions → New repository secret**:

- Nombre: `DEMO_DATABASE_URL`
- Valor: el connection string **directo** de Neon.

Después **Actions → Regenerar demo → Run workflow**. Tiene que terminar en verde en uno o dos
minutos.

### 3. API y frontend en Render

1. Crear cuenta en [render.com](https://render.com) entrando con GitHub.
2. **New → Blueprint** → elegir este repo. Render lee `render.yaml` y propone dos servicios:
   `polleria-demo-api` y `polleria-demo`.
3. Va a pedir los valores marcados como `sync: false`:
   - `DATABASE_URL` (API): el connection string **pooled** de Neon.
   - `ORIGENES_PERMITIDOS` (API) y `VITE_API_URL` (frontend): todavía no sabés las URLs. Poné
     cualquier valor, por ejemplo `https://x.com`, y lo corregís en el paso 4.
4. Cuando los dos servicios tengan URL:
   - En `polleria-demo-api` → Environment: `ORIGENES_PERMITIDOS` = URL del frontend **sin barra
     final** (ej. `https://polleria-demo.onrender.com`).
   - En `polleria-demo` → Environment: `VITE_API_URL` = URL de la API (ej.
     `https://polleria-demo-api.onrender.com`). Guardar y **Manual Deploy → Clear build cache &
     deploy**: Vite mete la variable en el bundle al compilar, así que hay que reconstruir.
5. Abrir la URL del frontend y entrar con cualquier botón de rol.

### 4. Probar

- `https://<api>/api/salud` → `{"ok":true}`.
- Entrar como **Cajero**, abrir turno con 0 y 0, cargar un pedido y cobrarlo.
- Entrar como **Admin** → Dashboard y Reportes tienen dos semanas de datos.

## Limitaciones conocidas

- **Primer request lento.** El plan gratis de Render duerme la API; la primera visita después de
  un rato tarda hasta un minuto. El login lo avisa.
- **Sesiones cortas en algunos navegadores.** Frontend y API viven en subdominios distintos de
  `onrender.com`, así que la cookie de refresh es de terceros. Safari o el modo incógnito de
  Chrome pueden bloquearla: la sesión dura lo que el access token (15 min) y después pide login.
  Se resuelve con un dominio propio para los dos.
- **Comanderas.** No hay impresoras en la demo; el resto del flujo de pedidos funciona igual.
