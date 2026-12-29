import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/roles";

/** No home screen: "/home" (after login, the logo) sends each role to its main page. */
export default async function HomePage() {
  const staff = await requireStaff();
  redirect(homeFor(staff.role));
}
