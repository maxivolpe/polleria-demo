# Casos de prueba en el local — "Limón & Chimi"

> Guion para la prueba presencial. Está pensado para hacerse de arriba hacia
> abajo: cada bloque deja el sistema en el estado que necesita el siguiente.
>
> **Cómo usarlo**: al lado de cada caso hay un resultado esperado. Si lo que
> pasa en la pantalla es distinto, anotalo con el número del caso, qué se
> esperaba y qué salió. No hace falta más detalle que eso.
>
> Los datos de prueba se generan con `npx tsx prisma/datos-prueba.ts`
> (ver [`prisma/datos-prueba.ts`](prisma/datos-prueba.ts)).

- **Frontend**: https://herramientapresentacionefb.site
- **API**: https://api.herramientapresentacionefb.site

---

## 0. Antes de arrancar

| # | Verificación | Resultado esperado |
|---|---|---|
| 0.1 | Entrar como ADMIN → Turnos | El Local 1 **no** tiene turno abierto |
| 0.2 | Admin → Catálogo → Comanderas | Lista vacía (a propósito: ver §9) |
| 0.3 | Admin → Stock → Local 1 | Hay stock de todo lo que se vende |
| 0.4 | Admin → Transferencias | 2 remitos en `PENDIENTE_RECEPCION` hacia el Local 1 |

**Usuarios** (los del seed de demo):

| Usuario | Clave | Rol |
|---|---|---|
| `admin` | `admin123` | ADMINISTRADOR |
| `ariel` / `eliana` / `ema` | `socio123` | SOCIO (solo lectura) |
| `encargado` | `encargado123` | ENCARGADO — Local 1 |
| `cajero` | `cajero123` | CAJERO — Local 1 |
| `produccion` | `produccion123` | PRODUCCION |

> Si Pablo creó usuarios propios desde el panel, usar esos. Los usuarios
> `cajero1`, `cajero2`, `admin1`, `admin2`, `produccion1` y `produccion2` ya
> existen en la base pero sus claves las puso él.

---

## 1. Apertura de caja (CAJERO, Local 1)

| # | Paso | Resultado esperado |
|---|---|---|
| 1.1 | Entrar como `cajero` | Va directo a la pantalla de abrir turno. **No** deja entrar al POS |
| 1.2 | Mirar la pantalla de arqueo | Solo dos campos. **Ningún** monto de referencia, ningún saldo anterior |
| 1.3 | Cargar **efectivo = 0** y **pollos marcados = 0**, confirmar | Turno `ABIERTO`, entra al POS |

> **Los datos quedaron preparados para que esto cuadre**: el último turno del
> Local 1 cerró con la caja vacía y sin pollos en la parrilla.

### 1.4 — Bloqueo por diferencia (opcional, hace perder unos minutos)

| # | Paso | Resultado esperado |
|---|---|---|
| 1.4.a | Cerrar el turno (§7) y volver a abrir cargando un número **equivocado** | Turno `BLOQUEADO`. Mensaje genérico: "Hay una diferencia en el conteo…". **No** dice de cuánto ni si falta o sobra |
| 1.4.b | Como ADMIN, panel de Turnos | Aparece la notificación con monto esperado, contado, diferencia, local y **los dos cajeros** |
| 1.4.c | Admin → "Desbloquear" | El POS del cajero se destraba solo (sin recargar la página) |
| 1.4.d | Alternativa: Admin genera clave de emergencia y se la dicta | 8 caracteres, un solo uso, vence a los 10 min. La opción de ingresarla está escondida en un rincón de la pantalla de bloqueo |
| 1.4.e | Probar la misma clave **dos veces** | La segunda falla con un error genérico (`CLAVE_INVALIDA`) |

---

## 2. Venta en el POS (CAJERO)

| # | Paso | Resultado esperado |
|---|---|---|
| 2.1 | Mirar la grilla de productos | Primero la categoría madre (Pollos, Sándwiches, Empanadas…), después la categoría |
| 2.2 | Mirar el bloque de más vendidos | Arriba están los combos de pollo con fritas (es lo que más se vendió en el histórico cargado) |
| 2.3 | Cargar **1 Pollo c/Fritas Grandes** | Total $29.000 |
| 2.4 | Subir a **2** | Total **$56.000**, no $58.000 (precio por volumen) |
| 2.5 | Cargar **13 empanadas de carne** | Cobra 12 + 1 = $17.600, no 13 × $1.600 |
| 2.6 | Agregar una aclaración a un ítem ("sin sal") | Queda visible en el carrito |
| 2.7 | Confirmar el pedido | Pasa a `EN_PREPARACION` y **descuenta stock ahí mismo**, no al cobrar |
| 2.8 | Admin → Stock → Local 1, antes y después | Bajó 1 pollo marcado y 1 papa grande por cada combo |
| 2.9 | Marcar listo y cobrar en **efectivo** con un billete más grande | Muestra el vuelto. En la caja queda el neto |
| 2.10 | Otro pedido, cobrar **mitad efectivo / mitad Mercado Pago** | Acepta el pago combinado |
| 2.11 | Otro pedido, cobrar con **crédito** y elegir "Crédito 3 cuotas" | Suma 15% de recargo, mostrado aparte del total del pedido |
| 2.12 | Intentar cobrar 100% Mercado Pago **por más del total** | Error `VUELTO_SIN_EFECTIVO` en castellano |

### 2.13 — Pedido para retirar

| # | Paso | Resultado esperado |
|---|---|---|
| 2.13.a | Cargar un pedido **A_RETIRAR** con nombre de cliente | Queda en la lista de pendientes |
| 2.13.b | Marcarlo listo y cobrarlo cuando "llega el cliente" | Pasa a `ENTREGADO` |

### 2.14 — Socio y empleado

| # | Paso | Resultado esperado |
|---|---|---|
| 2.14.a | Carrito → beneficiario **Socio** → elegir Ariel | Total $0. Obliga a elegir cuál socio |
| 2.14.b | Cerrarlo | Queda `ENTREGADO` **sin ningún pago**. El stock igual se descontó |
| 2.14.c | Otro pedido → beneficiario **Empleado** | Aplica el 20% de descuento, redondeado hacia abajo por línea |
| 2.14.d | Admin → Catálogo → cambiar el descuento a 15% y repetir | El pedido nuevo sale al 15%; **el anterior no cambia** |

---

## 3. Circuito del pollo

| # | Paso | Resultado esperado |
|---|---|---|
| 3.1 | Caja → "Marcar pollos" → 10 | Baja 10 de "Pollo a la leña (entero)", sube 10 de "…— MARCADO" |
| 3.2 | Vender **1 pollo entero** | Descuenta del **MARCADO**, no del fresco |
| 3.3 | Vender **1 medio pollo** | Descuenta **0,5** del marcado |
| 3.4 | Vender un combo de ½ pollo | Ídem: 0,5 del marcado + la papa |
| 3.5 | Marcar más pollos de los que hay frescos | Error claro de stock. **Nunca** queda en negativo |
| 3.6 | Admin → Catálogo → intentar renombrar o desactivar "…— MARCADO" | Error `PRODUCTO_RESERVADO_SISTEMA` (409) |

---

## 4. Recepción ciega de mercadería (CAJERO o ENCARGADO)

Hay **2 remitos pendientes** esperando en el Local 1.

| # | Paso | Resultado esperado |
|---|---|---|
| 4.1 | Abrir el primero | Ve producto y origen. **No** ve la cantidad enviada por ninguna parte |
| 4.2 | Cargar un número **equivocado a propósito** | "Los números no coinciden. ¿Recontar o confirmar igual?" — sin decir cuánto ni de qué lado está el error. El stock **no** se movió |
| 4.3 | Probar con otro número equivocado, más lejos del real | **El mismo mensaje**, idéntico (no da pistas por el tamaño de la diferencia) |
| 4.4 | Verificar que el cajero **no** puede forzar el cierre | La opción de "confirmar igual" no está: la decisión es del admin |
| 4.5 | Admin → Transferencias → "REVISAR Y CERRAR" | Ve enviado, recibido, diferencia, los dos usuarios y la hora |
| 4.6 | Admin cierra con la cantidad declarada | Estado `CONFIRMADA_CON_DISCREPANCIA`. Entra al stock **lo declarado por el receptor**, no lo enviado |
| 4.7 | Recibir el segundo remito con el número **correcto** | `CONFIRMADA`, el stock sube |
| 4.8 | Recibir mercadería **sin turno abierto** | Funciona igual: la mercadería llega aunque la caja no haya abierto |

---

## 5. Operaciones de caja (CAJERO)

| # | Paso | Resultado esperado |
|---|---|---|
| 5.1 | Gasto: $15.000, efectivo, categoría LEÑA/CARBON | Se registra |
| 5.2 | Gasto con categoría **OTRO** sin escribir descripción | No deja avanzar |
| 5.3 | Intentar pagar un gasto con **tarjeta** | Solo permite EFECTIVO o MERCADO_PAGO |
| 5.4 | Retiro parcial: $50.000, efectivo | El selector de socio tiene **exactamente** Ariel / Eliana / Ema. No hay texto libre |
| 5.5 | Después del retiro, buscar el total retirado en la pantalla del cajero | **No aparece en ningún lado** |
| 5.6 | Atención/regalía: 1 gaseosa, motivo "Cliente frecuente" | Descuenta stock, **no** genera pago |
| 5.7 | Atención con motivo **OTRO** sin detalle | No deja avanzar |
| 5.8 | Merma: 2 papas fritas quemadas | Sale del stock, no toca la caja |
| 5.9 | Retorno a producción: 3 milanesas | Baja del local, sube en producción |
| 5.10 | Admin → Producción → líneas de ingreso | Apareció una línea nueva del proveedor "Retorno interno" con el comentario del local y el turno |

---

## 6. Estados del pedido

| # | Paso | Resultado esperado |
|---|---|---|
| 6.1 | Anular un pedido `EN_PREPARACION` | **Repone todo el stock** |
| 6.2 | Admin → Auditoría → buscar esa anulación | Guardó el pedido **completo** tal como estaba: todos los ítems y precios |
| 6.3 | Intentar anular un pedido `ENTREGADO` | No se puede, nunca |
| 6.4 | Marcar un pedido listo y después "no retirado" | Pasa a `LISTO_NO_RETIRADO` |
| 6.5 | Reasignarlo a otro cliente | Crea un pedido nuevo con los precios congelados del original y **no descuenta stock otra vez** |
| 6.6 | Marcar otro como perdido | `PERDIDO`. **No repone** stock (el producto se tiró) |
| 6.7 | Modificar un pedido `EN_PREPARACION` (agregar y sacar ítems) | Ajusta el stock por la diferencia neta, no por el total |
| 6.8 | Doble click en "Confirmar" | Se crea **un solo** pedido |

---

## 7. Cierre de turno (CAJERO)

| # | Paso | Resultado esperado |
|---|---|---|
| 7.1 | Cerrar turno → pantalla de arqueo | Dos campos, **sin ninguna referencia** |
| 7.2 | Cargar el efectivo real y los pollos que quedan en la parrilla | Cierra |
| 7.3 | Mirar el resumen que le muestra al cajero | Ventas **por unidad** (cuántos pollos, cuántas milanesas). **Cero pesos** en pantalla |
| 7.4 | Buscar la diferencia de caja en esa pantalla | **No está** |
| 7.5 | Cerrar con una diferencia a propósito | **Cierra igual** (el bloqueo es solo en apertura). Queda la alerta para el admin |
| 7.6 | Después de cerrar | La sesión del cajero se cierra sola |
| 7.7 | Admin → Reportes → Cierres de caja | Ahí sí: esperado, contado y diferencia |

---

## 8. Producción (rol PRODUCCION, **desde el celular**)

| # | Paso | Resultado esperado |
|---|---|---|
| 8.1 | Entrar como `produccion` en un teléfono | La interfaz entra bien en la pantalla, botones grandes |
| 8.2 | Ingreso de mercadería → elegir proveedor **"Otro"** | Obliga a escribir un comentario |
| 8.3 | Cargar 2 líneas del **mismo** producto | Quedan como **dos partidas separadas**, no se fusionan |
| 8.4 | Cargar remito 10 kg / pesada real 9,6 kg | El stock sube por **9,6**, no por 10 |
| 8.5 | Sacar foto del remito | Se sube y queda asociada |
| 8.6 | Abrir un lote de milanesa de nalga | Los insumos vienen **precargados** desde la ficha, repartidos entre partidas |
| 8.7 | Buscar en toda la pantalla cuántas unidades "deberían" salir | **No aparece en ningún lado** |
| 8.8 | Cargar más insumo del que hay en stock | Bloquea con mensaje claro: "No hay suficiente X. Tenés N y quisiste usar M" |
| 8.9 | Corregir a mano lo realmente usado antes de cerrar | Lo acepta y descuenta lo corregido |
| 8.10 | Cerrar el lote produciendo **bastante menos** de lo normal | Cierra sin problema. El operario **no ve** ninguna alerta ni desvío |
| 8.11 | Admin → Alertas | Ahí sí apareció `DESVIO_PRODUCCION` con producto, lote, operario, esperado, real y desvío |
| 8.12 | Generar una transferencia eligiendo **de qué lote** sale cada producto | Deja partir el envío en dos líneas de lotes distintos |

---

## 9. Comanderas

> **Están sin configurar a propósito.** El backend corre en la nube (Railway) y
> la impresora está en la red interna del local: desde afuera no hay forma de
> alcanzar su IP. No es un problema de configuración — no existe una IP que
> cargar que funcione.
>
> La solución pendiente es un agente que corra en una PC del local y le pida
> los tickets al backend (conexión saliente, atraviesa el router sin abrir
> nada). **No abrir el puerto 9100 a internet**: las térmicas no tienen
> ninguna autenticación.

| # | Paso | Resultado esperado |
|---|---|---|
| 9.1 | Vender con las comanderas sin configurar | La venta funciona normal, sin errores ni demoras |
| 9.2 | Si se llegan a cargar IPs y una impresora está apagada | El pedido se confirma **igual**; aparece un aviso que dice **cuál** comandera falló |

---

## 10. Vista del ADMIN

| # | Paso | Resultado esperado |
|---|---|---|
| 10.1 | Dashboard | Total vendido, cantidad de pedidos, ticket promedio, ventas por medio, gastos, retiros, mermas, alertas y lotes con desvío |
| 10.2 | Reportes → Ventas por producto | Los combos de pollo arriba de todo |
| 10.3 | Reportes → Ventas por medio de pago | Mercado Pago ~60%, efectivo ~30% |
| 10.4 | Reportes → Cierres de caja | 15 turnos, dos con diferencia |
| 10.5 | Reportes → Retiros por socio | Repartidos entre Ariel, Eliana y Ema |
| 10.6 | Reportes → Mermas por producto | Quemados y desperdicio de producción |
| 10.7 | Reportes → Rendimiento de producción | 36 lotes, dos marcados con desvío |
| 10.8 | Reportes → Gastos por categoría | Papas, leña, limpieza, bebidas, verdulería, condimentos |
| 10.9 | Reportes → Atenciones | Con motivo y responsable |
| 10.10 | Filtrar cualquier reporte por fecha y sucursal | Los números cambian de forma coherente |
| 10.11 | Alertas | Desvío de producción, discrepancia de transferencia, discrepancia de caja, bloqueo de turno y stock mínimo |
| 10.12 | Auditoría → ver detalle de cualquier registro | Pares campo/valor **legibles** (nombres, no `xxxId`) y la acción traducida al castellano |
| 10.13 | Auditoría → filtrar por usuario, fecha, acción, módulo | Filtra bien |
| 10.14 | Buscar cómo editar o borrar un registro de auditoría | **No existe**, por diseño |

### 10.15 — Trazabilidad (la prueba que más importa)

| # | Paso | Resultado esperado |
|---|---|---|
| 10.15.a | Elegir un pedido con **empanadas o milanesas** y pedir su trazabilidad | Reconstruye la cadena: proveedor → ingreso → partida → lote → transferencia → venta |
| 10.15.b | Elegir un pedido de **papas fritas o sandwich** | Dice que no encontró transferencia — **es correcto**: esos platos se arman en el local, no vienen de producción |

---

## 11. Control ciego — lo que NO se tiene que ver

Este bloque es el más importante del sistema: si algo de acá falla, es grave.

| # | Rol | Buscar… | Tiene que **NO** estar |
|---|---|---|---|
| 11.1 | CAJERO | Total vendido en pesos en el cierre | ❌ |
| 11.2 | CAJERO | Diferencia de caja, faltante o sobrante | ❌ |
| 11.3 | CAJERO | Total de retiros o de gastos del turno | ❌ |
| 11.4 | CAJERO | Cantidad enviada en una transferencia | ❌ |
| 11.5 | PRODUCCION | Unidades esperadas de un lote | ❌ |
| 11.6 | PRODUCCION | Porcentaje de desvío o alertas | ❌ |
| 11.7 | PRODUCCION | Cualquier dato de ventas o de caja | ❌ |
| 11.8 | SOCIO | Cualquier botón que **modifique** algo | ❌ (solo lectura) |
| 11.9 | Cualquiera | Precios o totales en un ticket de cocina | ❌ |

**Excepción conocida y querida** (pedido de Pablo): al cajero **sí** se le dice
*cuál* de los dos arqueos no cerró (la plata o los pollos), para que no pierda
tiempo buscando. Nunca el monto ni la dirección.

---

## 12. Aislamiento entre locales

| # | Paso | Resultado esperado |
|---|---|---|
| 12.1 | Entrar como cajero del Local 1 | Solo ve pedidos, stock y turno **de su local** |
| 12.2 | Intentar operar sobre el Local 2 | Error 403 |
| 12.3 | Abrir turno en los dos locales al mismo tiempo | Funciona, son independientes |
| 12.4 | Intentar abrir **dos turnos** en el mismo local | Error `TURNO_YA_ACTIVO` |

---

## 13. Errores que tienen que verse bien

| # | Paso | Resultado esperado |
|---|---|---|
| 13.1 | Vender un producto con stock exactamente **0** | Bloquea la venta. No es un aviso: no se puede |
| 13.2 | Vender algo que quede **por debajo** del mínimo configurado | Pop-up en el POS, y **se repite en cada venta siguiente** mientras siga bajo. No bloquea |
| 13.3 | Cortar el wifi del local un rato | Banner de "sin conexión". El carrito **no se pierde** |
| 13.4 | Volver a conectar | Sigue trabajando donde estaba |
| 13.5 | Dejar la sesión abierta más de 15 minutos y confirmar un pedido | Renueva el token solo, sin perder el carrito |
| 13.6 | Admin → Catálogo → crear un producto con un nombre que ya existe | Mensaje claro diciendo qué campo está repetido, no "Error interno" |
| 13.7 | Cualquier pantalla con la API caída | Mensaje con botón de **reintentar** |

---

## 14. Anotar durante la prueba

Cosas que solo se pueden resolver estando en el local:

- [ ] ¿Los botones son lo bastante grandes para usarlos apurado y con las manos ocupadas?
- [ ] ¿Cuántos toques lleva la venta más común (pollo con fritas)? ¿Se puede en menos?
- [ ] ¿Cuánto tarda en confirmarse un pedido? (si pasa de ~2,5 s, avisar)
- [ ] ¿Los nombres de los productos coinciden con cómo los llaman ellos?
- [ ] ¿Faltan productos en la carta? ¿Sobran?
- [ ] ¿Los precios por volumen son los correctos?
- [ ] ¿La lista de motivos de atención es la real del negocio?
- [ ] ¿Las categorías madre del POS son las que ellos usarían?
- [ ] **Medio pollo**: cuando se vende uno, ¿qué pasa físicamente con la otra mitad?
- [ ] ¿Cuánto pesa **una** milanesa de verdad? (la ficha usa 250 g como porción máxima)
- [ ] Bebidas: ¿precio fijo o variable?
- [ ] ¿30 minutos es el umbral correcto para avisar de un pedido no retirado?
- [ ] ¿Quién va a ser el ENCARGADO?
- [ ] ¿Los socios quieren ver las alertas en su panel?
- [ ] ¿El cajero necesita ver el stock del local?
- [ ] Ticket de MOSTRADOR: ¿copia igual a la de cocina, o formato distinto?

---

## 15. Después de la prueba

Los datos generados son de prueba y conviene borrarlos antes de arrancar en
serio, dejando el catálogo, los precios, las fichas y los usuarios:

```bash
npx tsx prisma/datos-prueba.ts --solo-limpiar
```
