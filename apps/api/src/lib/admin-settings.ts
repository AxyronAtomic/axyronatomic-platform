import { isPg, pg } from "./db.ts";
import { state } from "./state.ts";

export type AdminRuntimeSettings = {
  maintenanceEnabled: boolean;
  maintenanceMessage: string;
};

let cached: { value: AdminRuntimeSettings; expiresAt: number } | null = null;

export async function getAdminRuntimeSettings(): Promise<AdminRuntimeSettings> {
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.value;

  let value: AdminRuntimeSettings = {
    maintenanceEnabled: false,
    maintenanceMessage: "El servicio está temporalmente en mantenimiento. Inténtalo de nuevo más tarde.",
  };

  try {
    if (isPg()) {
      const row = (await pg().query(
        "SELECT maintenance_enabled,maintenance_message FROM admin_settings WHERE id='global' LIMIT 1",
      )).rows[0];
      if (row) {
        value = {
          maintenanceEnabled: row.maintenance_enabled === true,
          maintenanceMessage: String(row.maintenance_message || value.maintenanceMessage),
        };
      }
    } else {
      const row = state.sqlite.prepare(
        "SELECT maintenance_enabled,maintenance_message FROM admin_settings WHERE id='global' LIMIT 1",
      ).get() as any;
      if (row) {
        value = {
          maintenanceEnabled: row.maintenance_enabled === 1,
          maintenanceMessage: String(row.maintenance_message || value.maintenanceMessage),
        };
      }
    }
  } catch {
    // Fail open for availability if the optional admin-settings table is not yet migrated.
  }

  cached = { value, expiresAt: now + 5000 };
  return value;
}

export function invalidateAdminRuntimeSettingsCache() {
  cached = null;
}
