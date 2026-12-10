import { getDataProvider } from "@/services/data";
import { createProductsCatalogueResponse } from "@/lib/applicant/products";

export async function GET(request: Request) {
  return createProductsCatalogueResponse(request, getDataProvider());
}
