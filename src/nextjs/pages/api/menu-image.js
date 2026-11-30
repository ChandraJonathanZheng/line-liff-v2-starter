import { getDb } from "../../lib/server/db";
import { verifyMenuImageUrl } from "../../lib/server/menuImageUrl";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(request, response) {
  if (request.method !== "GET") return response.status(405).end();
  if (!UUID.test(String(request.query.tenant)) || !verifyMenuImageUrl(request.query)) return response.status(403).end();
  try {
    const { rows } = await getDb().query("select content_type, data from tenant_menu_images where tenant_id = $1", [request.query.tenant]);
    if (!rows.length) return response.status(404).end();
    response.setHeader("Content-Type", rows[0].content_type);
    response.setHeader("Cache-Control", "private, max-age=3600");
    return response.status(200).send(rows[0].data);
  } catch (error) {
    console.error("Menu image failed", error);
    return response.status(500).end();
  }
}
