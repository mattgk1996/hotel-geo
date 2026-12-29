export const ROLES = ["staff", "accounts", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  staff: "Staff",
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
  { href: "/dashboard", label: "Dashboard", roles: owner },
  { href: "/vouchers/new", label: "New voucher", roles: everyone },
  { href: "/vouchers", label: "My vouchers", roles: everyone },
  // Approvals go to the owner only for now; accounts may get them back with role management.
  { href: "/review", label: "Review", roles: owner },
  { href: "/vendors", label: "Vendors", roles: reviewers },
  { href: "/admin", label: "Masters", roles: owner },
];

/** Where "/home" (login, logo) lands: the dashboard for the owner, own vouchers for everyone else. */
export function homeFor(role: Role): string {
  return role === "admin" ? "/dashboard" : "/vouchers";
}

export function navForRole(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}
