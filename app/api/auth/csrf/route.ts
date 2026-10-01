import { issueCsrf } from "@/lib/auth/csrf";
import { json } from "@/lib/http";

export async function GET() {
  const token = await issueCsrf();
  return json({ token });
}
