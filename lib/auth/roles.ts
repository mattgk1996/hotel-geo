export const ROLES = ["staff", "accounts", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  staff: "FO",
  accounts: "Accounts",
  admin: "Admin",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export type NavItem = { href: string; label: string; roles: readonly Role[] };

const everyone = ROLES;
const reviewers = ["accounts", "admin"] as const;
const owner = ["admin"] as const;

/** Role-based navigation (spec §8). Order is the order shown in the app. */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/dashboard", label: "Dashboard", roles: reviewers },
  { href: "/vouchers/new", label: "New voucher", roles: everyone },
  { href: "/vouchers", label: "Vouchers", roles: everyone },
  { href: "/review", label: "Review", roles: reviewers },
  { href: "/vendors", label: "Vendors", roles: reviewers },
  { href: "/admin", label: "Masters", roles: owner },
];

/**
 * Roles (owner, Dec 2026): FO (`staff`) only adds vouchers and sees their own; Accounts approves,
 * manages vendors and sees the dashboard; Admin also manages masters (staff, departments, heads)
 * and is the only one who can void. The database enforces the same split (RLS + guard trigger).
 */
export function canReview(role: Role): boolean {
  return role === "accounts" || role === "admin";
}

/** Where "/home" (login, logo) lands: dashboard for admin, review queue for accounts, own vouchers for FO. */
export function homeFor(role: Role): string {
  return role === "admin" ? "/dashboard" : role === "accounts" ? "/review" : "/vouchers";
}

export function navForRole(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}
