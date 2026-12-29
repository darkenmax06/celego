"use client";

import { useState } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { cn } from "@/lib/utils";
import FlotaClient from "./flota-client";
import MapClient from "./map-client";
import MdmClient from "./mdm-client";

const TABS = [
  { key: "MDM", label: "Teléfonos gestionados" },
  { key: "MAP", label: "Mapa y rutas" },
  { key: "APP", label: "App de entregas" },
] as const;

export default function FlotaTabs() {
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("MDM");

  return (
    <div>
      <PageHeader
        title="Flota móvil"
        subtitle="Teléfonos de la empresa controlados por el MDM y dispositivos que usan la app de entregas."
      />
      <div className="mb-5 flex flex-wrap gap-2" role="tablist">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={cn(
              "rounded-lg px-4 py-2 text-sm font-semibold",
              tab === item.key ? "bg-[#0f2544] text-white" : "text-slate-600 hover:bg-slate-100",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === "MDM" ? <MdmClient /> : tab === "MAP" ? <MapClient /> : <FlotaClient />}
    </div>
  );
}
