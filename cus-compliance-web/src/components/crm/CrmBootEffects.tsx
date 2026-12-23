"use client";

import { useEffect } from "react";
import { useCrm } from "./CrmProvider";
import { wasBackedUpToday } from "@/lib/crm";

let backupDone = false;

/** Runs once while CrmProvider is mounted (survives route changes). */
export function CrmBootEffects() {
  const { ready, toast } = useCrm();

  useEffect(() => {
    if (!ready || backupDone) return;
    const timer = setTimeout(() => {
      backupDone = true;
      if (!wasBackedUpToday()) {
        toast(
          "Daily backup reminder: download today's backup before closing.",
          "info"
        );
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [ready, toast]);

  return null;
}
