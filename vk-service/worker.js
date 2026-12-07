/**
 * Larenkova Brand VK bridge
 * Cloudflare Worker. Secrets are configured in the Cloudflare dashboard,
 * never committed to this repository.
 */
const VK_API = "https://api.vk.com/method";
const VK_VERSION = "5.199";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function vk(method, params, token) {
  const body = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    access_token: token,
    v: VK_VERSION,
  });
  const response = await fetch(`${VK_API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await response.json();
  if (data.error) {
    const err = new Error(data.error.error_msg || "VK API error");
    err.vk = data.error;
    throw err;
  }
  return data.response;
}

function authorized(request, env) {
  const header = request.headers.get("authorization") || "";
  return Boolean(env.CONTROL_SECRET) && header === `Bearer ${env.CONTROL_SECRET}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "larenkova-vk-bridge" });
    }
    if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
    if (!env.VK_GROUP_ID) return json({ error: "VK_GROUP_ID secret is not configured" }, 500);

    try {
      if (request.method === "GET" && url.pathname === "/posts") {
        if (!env.VK_READ_TOKEN) return json({ error: "VK_READ_TOKEN secret is not configured" }, 500);
        const count = Math.min(Math.max(Number(url.searchParams.get("count") || 10), 1), 100);
        const response = await vk("wall.get", {
          domain: "larenkovabrand.shop",
          count,
          filter: "owner",
        }, env.VK_READ_TOKEN);
        return json({ ok: true, posts: response.items || [], count: response.count || 0 });
      }

      if (request.method === "GET" && url.pathname === "/comments") {
        if (!env.VK_READ_TOKEN) return json({ error: "VK_READ_TOKEN secret is not configured" }, 500);
        const postId = Number(url.searchParams.get("post_id"));
        if (!Number.isInteger(postId) || postId <= 0) return json({ error: "A valid post_id is required" }, 400);
        const count = Math.min(Math.max(Number(url.searchParams.get("count") || 20), 1), 100);
        const response = await vk("wall.getComments", {
          owner_id: -Number(env.VK_GROUP_ID),
          post_id: postId,
          count,
          sort: "desc",
        }, env.VK_READ_TOKEN);
        return json({ ok: true, comments: response.items || [], count: response.count || 0 });
      }

      if (request.method === "POST" && url.pathname === "/publish") {
        if (!env.VK_PUBLISH_TOKEN) {
          return json({
            error: "VK_PUBLISH_TOKEN is not configured. wall.post requires a user access token; a community token alone is not sufficient.",
          }, 409);
        }
        const body = await request.json();
        const message = typeof body.message === "string" ? body.message.trim() : "";
        if (!message) return json({ error: "message is required" }, 400);
        if (message.length > 15000) return json({ error: "message is too long" }, 400);
        const response = await vk("wall.post", {
          owner_id: -Number(env.VK_GROUP_ID),
          from_group: 1,
          message,
        }, env.VK_PUBLISH_TOKEN);
        return json({ ok: true, post_id: response.post_id, owner_id: -Number(env.VK_GROUP_ID) });
      }

      if (request.method === "POST" && url.pathname === "/comment") {
        if (!env.VK_PUBLISH_TOKEN) return json({ error: "VK_PUBLISH_TOKEN is not configured" }, 409);
        const body = await request.json();
        const postId = Number(body.post_id);
        const message = typeof body.message === "string" ? body.message.trim() : "";
        if (!Number.isInteger(postId) || postId <= 0 || !message) {
          return json({ error: "Valid post_id and non-empty message are required" }, 400);
        }
        const response = await vk("wall.createComment", {
          owner_id: -Number(env.VK_GROUP_ID),
          post_id: postId,
          message,
          from_group: 1,
        }, env.VK_PUBLISH_TOKEN);
        return json({ ok: true, comment_id: response });
      }

      return json({ error: "Not found" }, 404);
    } catch (error) {
      return json({
        error: error.message || "Request failed",
        vk_error_code: error.vk?.error_code || null,
      }, 502);
    }
  },
};
