import type { SessionUser } from "./auth/session";
import type { Scope } from "./lib/scope";

// VAPID_JWK (secret): the key push messages are signed with; without it only the in-app bell works.
// SIGNUP_OPEN: "true" lets anyone create a new company (self-serve SaaS). Off unless set.
export type Env = { DB: D1Database; SIGNUP_OPEN?: string; VAPID_JWK?: string };

export type Role = "owner" | "accountant" | "sales_manager" | "rep" | "warehouse" | "viewer";

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: SessionUser;
    companyId: string;
    role: Role;
    repId: string | null;
    scope: Scope;
  };
};
