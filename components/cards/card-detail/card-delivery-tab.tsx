export type DeliveryProof = {
  id: string;
  capturedAt: string;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  messenger: { nombre: string };
};

export type CardImage = {
  id: string;
  fileName: string;
  isContract: boolean;
  createdAt: string;
  uploadedBy: { name: string } | null;
};

const PHOTOS = [
  ["acuse", "Acuse firmado"],
  ["cedula", "Cédula"],
] as const;

function Photo({ url, label }: { url: string; label: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block min-w-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- private image: the optimizer has no session */}
      <img src={url} alt={label} loading="lazy" className="h-72 w-full rounded-xl border border-slate-200 bg-slate-50 object-contain" />
      <span className="mt-1 block break-words text-xs text-slate-600">{label}</span>
    </a>
  );
}

export function CardDeliveryTab({
  cardId,
  proofs,
  images,
}: {
  cardId: string;
  proofs: DeliveryProof[];
  images: CardImage[];
}) {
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
            {PHOTOS.map(([kind, label]) => (
              <Photo key={kind} url={`/api/tarjetas/${cardId}/entregas/${proof.id}?foto=${kind}`} label={label} />
            ))}
          </div>
        </section>
      ))}
      {images.length ? (
        <section>
          <p className="text-sm font-semibold text-slate-900">Imágenes cargadas por la oficina</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {images.map((image) => (
              <Photo
                key={image.id}
                url={`/api/tarjetas/${cardId}/imagenes/${image.id}`}
                label={`${image.isContract ? "Contrato · " : ""}${image.fileName} · ${image.uploadedBy?.name ?? "Usuario eliminado"} · ${new Date(image.createdAt).toLocaleString("es-DO")}`}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
