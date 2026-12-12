// Hosts that must render the isolated administration console.
// The main host is fixed; the admin service can add its Railway preview host
// with VITE_ADMIN_HOST at build time (for example a *.up.railway.app domain
// while the custom domain is not resolving).
const configured = String((import.meta as any).env?.VITE_ADMIN_HOST || "").trim().toLowerCase();

export const ADMIN_HOSTS = ["admin.axyronatomic.com", configured].filter(Boolean);

export function isAdminHost(hostname: string): boolean {
  return ADMIN_HOSTS.includes(hostname.toLowerCase());
}
