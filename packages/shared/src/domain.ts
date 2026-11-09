export type Role = "user" | "admin";
export type UserStatus = "active" | "suspended" | "blocked";
export type PlanInterval = "month";
export type SubscriptionStatus = "active" | "past_due" | "canceled" | "expired";
export type InvoiceKind = "subscription" | "credits";
export type InvoiceStatus = "pending" | "paid" | "failed" | "canceled";
export type GpuJobStatus = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";

export interface PublicUser {
  id: string;
  email: string;
  role: Role;
  status: UserStatus;
  emailVerifiedAt: string | null;
  createdAt: string;
}
