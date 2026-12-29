export type DeliveryProof = {
  id: string;
  capturedAt: string;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  messenger: { nombre: string };
};

const PHOTOS = [
  ["acuse", "Acuse firmado"],
  ["cedula", "Cédula"],
] as const;

export function CardDeliveryTab({ cardId, proofs }: { cardId: string; proofs: DeliveryProof[] }) {
  return (
    <div className="space-y-6">
      {proofs.map((proof) => (
        <section key={proof.id}>
          <p className="text-sm font-semibold text-slate-900">
            {proof.messenger.nombre} · {new Date(proof.capturedAt).toLocaleString("es-DO")}
          </p>
          <p className="text-xs text-slate-500">
            {proof.latitude !== null && proof.longitude !== null ? (
              <a
                href={`https://www.openstreetmap.org/?mlat=${proof.latitude}&mlon=${proof.longitude}#map=18/${proof.latitude}/${proof.longitude}`}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-blue-700 underline"
              >
                Ver dónde se entregó
                {proof.accuracy !== null ? ` (±${Math.round(proof.accuracy)} m)` : ""}
              </a>
            ) : (
              "Sin ubicación: el teléfono no la pudo obtener."
            )}
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {PHOTOS.map(([kind, label]) => {
              const url = `/api/tarjetas/${cardId}/entregas/${proof.id}?foto=${kind}`;
              return (
                <a key={kind} href={url} target="_blank" rel="noreferrer" className="block">
                  {/* eslint-disable-next-line @next/next/no-img-element -- private image: the optimizer has no session */}
                  <img src={url} alt={label} className="h-72 w-full rounded-xl border border-slate-200 bg-slate-50 object-contain" />
                  <span className="mt-1 block text-xs text-slate-600">{label}</span>
                </a>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
