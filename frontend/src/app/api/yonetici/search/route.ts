import { proxyEmployeeProductSearch } from "@/lib/employee-product-proxy";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return proxyEmployeeProductSearch(request, "/api/products/search");
}
