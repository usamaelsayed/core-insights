import type { SessionUser } from "./auth/session";

export type Env = { DB: D1Database };

export type Role = "owner" | "accountant" | "sales_manager" | "rep" | "warehouse" | "viewer";

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: SessionUser;
    companyId: string;
    role: Role;
    repId: string | null;
  };
};
