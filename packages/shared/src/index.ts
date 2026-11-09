export const APP_NAME = "AXYRON ATOMIC";
export const APP_BASE_URL = "https://axyronatomic.com";

export const PLATFORM_ROUTES = [
  "/",
  "/register",
  "/login",
  "/chat",
  "/pricing",
  "/account",
  "/billing",
  "/credits",
  "/api",
  "/admin",
] as const;

export type PlatformRoute = (typeof PLATFORM_ROUTES)[number];

export type InferenceStatus = "pending_integration" | "unavailable";
export * from "./domain.ts";

export const TERMS_VERSION = "draft-0.1";
export const PRIVACY_VERSION = "draft-0.1";
