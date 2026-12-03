import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthContext';
import { listarSucursales } from '../../api/sucursales';
import { listarTransferencias } from '../../api/transferencias';
import type { Sucursal, Transferencia } from '../../api/types';
import { EntregasPendientes } from './EntregasPendientes';
import { ConteoCiego } from './ConteoCiego';
import { ResultadoRecepcion } from './ResultadoRecepcion';
import { MisRecepciones } from './MisRecepciones';
import { StockLocal } from './StockLocal';
import { CajaTab } from './caja/CajaTab';

type Pantalla = 'lista' | 'conteo' | 'ok' | 'diff' | 'historial';
// "caja" (POS + turnos, módulo 2) es la tab por defecto; "recibir" mantiene
// intacto el flujo de recepción ciega del módulo 1 — recibir mercadería no
// requiere turno abierto (la caja y la mercadería son circuitos distintos).
type Tab = 'caja' | 'recibir' | 'stock';

const CLAVE_SUCURSAL = 'polleria.sucursalLocal';

export function ShellLocal() {
  const { usuario, salir } = useAuth();
  const esEncargado = usuario?.rol === 'ENCARGADO';

  const sucursales = useQuery({ queryKey: ['sucursales'], queryFn: listarSucursales });
  const locales = sucursales.data?.filter((s) => s.tipo === 'VENTA') ?? [];

  // Si el usuario ya tiene una sucursal fija asignada (backend la valida en
  // cada recepción), se usa esa siempre — no hay picker que valga: intentar
  // operar sobre otro local devuelve SUCURSAL_NO_AUTORIZADA de todos modos.
  // El picker manual solo queda como red de contención para cuentas viejas
  // sin sucursal asignada (ver CLAUDE.md §11).
  const sucursalFija = usuario?.sucursalId ?? null;

  const [sucursalElegida, setSucursalElegida] = useState<number | null>(() => {
    const guardado = sessionStorage.getItem(CLAVE_SUCURSAL);
    return guardado ? Number(guardado) : null;
  });

  useEffect(() => {
    if (sucursalFija == null && sucursalElegida == null && locales.length > 0) {
      setSucursalElegida(locales[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locales.length, sucursalFija]);

  useEffect(() => {
    if (sucursalFija == null && sucursalElegida != null) {
      sessionStorage.setItem(CLAVE_SUCURSAL, String(sucursalElegida));
    }
  }, [sucursalElegida, sucursalFija]);

  const sucursalId = sucursalFija ?? sucursalElegida;

  const sucursal: Sucursal | undefined = locales.find((s) => s.id === sucursalId);

  // Contador en la pestaña Recibir: el caso que planteó Pablo es que la
  // mercadería ya llegó al local y el cajero, ocupado vendiendo, nunca entró a
  // confirmarla — la transferencia queda colgada sin que nadie lo note.
  const pendientesQ = useQuery({
    queryKey: ['transferencias', 'pendientes', sucursalId],
    queryFn: () => listarTransferencias({ estado: 'PENDIENTE_RECEPCION', sucursalDestinoId: sucursalId! }),
    enabled: sucursalId != null,
    refetchInterval: 15000,
  });
  const cantidadPendientes = pendientesQ.data?.length ?? 0;

  const [tab, setTab] = useState<Tab>('caja');
  const [pantalla, setPantalla] = useState<Pantalla>('lista');
  const [transferenciaActual, setTransferenciaActual] = useState<Transferencia | null>(null);
  const [valoresConteo, setValoresConteo] = useState<Record<number, number>>({});

  function irALista() {
    setPantalla('lista');
    setTransferenciaActual(null);
    setValoresConteo({});
  }

  return (
    <div className="relative flex h-screen w-full flex-col overflow-hidden bg-panel">
        <div className="flex items-center gap-3 border-b border-borde bg-white px-5.5 py-3.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-[11px] bg-acento text-sm font-extrabold text-texto">
            PD
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold">Hola, {usuario?.nombre}</div>
            <div className="flex items-center gap-1.5 text-sm text-texto-suave">
              <span>{esEncargado ? 'Encargado' : 'Cajero'}</span>
              {sucursalFija == null && locales.length > 1 ? (
                <select
                  value={sucursalElegida ?? ''}
                  onChange={(e) => setSucursalElegida(Number(e.target.value))}
                  className="rounded-md border border-borde-fuerte bg-white px-1.5 py-0.5 text-sm"
                >
                  {locales.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.nombre}
                    </option>
                  ))}
                </select>
              ) : (
                sucursal && <span>· {sucursal.nombre}</span>
              )}
            </div>
          </div>
          <div className="flex gap-2 rounded-xl bg-chip p-1.5">
            <button
              type="button"
              onClick={() => setTab('caja')}
              className={`min-h-[46px] cursor-pointer rounded-lg px-4.5 text-base font-bold ${
                tab === 'caja' ? 'bg-primario text-white' : 'bg-transparent text-texto-suave'
              }`}
            >
              Caja
            </button>
            <button
              type="button"
              onClick={() => setTab('recibir')}
              className={`relative min-h-[46px] cursor-pointer rounded-lg px-4.5 text-base font-bold ${
                tab === 'recibir'
                  ? 'bg-primario text-white'
                  : cantidadPendientes > 0
                    ? 'bg-error text-white'
                    : 'bg-transparent text-texto-suave'
              }`}
            >
              Recibir
              {cantidadPendientes > 0 && (
                <span
                  aria-label={`${cantidadPendientes} recepciones pendientes`}
                  className="ml-1.5 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-white px-1.5 text-sm font-extrabold text-error"
                >
                  {cantidadPendientes}
                </span>
              )}
            </button>
            {esEncargado && (
              <button
                type="button"
                onClick={() => setTab('stock')}
                className={`min-h-[46px] cursor-pointer rounded-lg px-4.5 text-base font-bold ${
                  tab === 'stock' ? 'bg-primario text-white' : 'bg-transparent text-texto-suave'
                }`}
              >
                Stock
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => void salir()}
            className="min-h-11 cursor-pointer rounded-[10px] border border-borde-fuerte bg-white px-4 text-sm font-semibold text-texto-suave hover:text-texto"
          >
            Salir
          </button>
        </div>

        {tab === 'caja' ? (
          sucursalId != null && <CajaTab sucursalId={sucursalId} />
        ) : tab === 'stock' ? (
          sucursalId != null && <StockLocal sucursalId={sucursalId} sucursalNombre={sucursal?.nombre ?? ''} />
        ) : (
          <>
            {pantalla === 'lista' && sucursalId != null && (
              <EntregasPendientes
                sucursalId={sucursalId}
                onAbrir={(t) => {
                  setTransferenciaActual(t);
                  setValoresConteo({});
                  setPantalla('conteo');
                }}
                onIrHistorial={() => setPantalla('historial')}
              />
            )}

            {pantalla === 'conteo' && transferenciaActual && (
              <ConteoCiego
                transferencia={transferenciaActual}
                valores={valoresConteo}
                onCambiarValores={setValoresConteo}
                onVolver={irALista}
                onCoincide={() => setPantalla('ok')}
                onNoCoincide={() => setPantalla('diff')}
              />
            )}

            {pantalla === 'ok' && (
              <ResultadoRecepcion variante="ok" onListo={irALista} />
            )}

            {pantalla === 'diff' && transferenciaActual && (
              <ResultadoRecepcion
                variante="diff"
                onRecontar={() => setPantalla('conteo')}
                onSalir={irALista}
              />
            )}

            {pantalla === 'historial' && sucursalId != null && (
              <MisRecepciones sucursalId={sucursalId} onVolver={irALista} />
            )}
          </>
        )}
    </div>
  );
}
