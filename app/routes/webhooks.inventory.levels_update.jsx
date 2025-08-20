import { authenticate, apiVersion } from "../shopify.server";
import prisma from "../db.server";
import { sendLowStockEmail } from "../email.server";

export const action = async ({ request }) => {
  const { payload, topic, shop, session } = await authenticate.webhook(request);

  try {
    console.log(`[webhook] ${topic} for ${shop}`);
    const level = payload.inventory_level || payload;
    const inventoryItemId = String(level.inventory_item_id ?? level.inventoryItemId);
    const available = Number(level.available);

    if (!inventoryItemId || Number.isNaN(available)) {
      console.log("[webhook] Missing inventoryItemId or available", { inventoryItemId, available });
      return new Response();
    }

    const alert = await prisma.alert.findFirst({
      where: {
        shop,
        inventoryItemId,
      },
    });

    if (!alert) {
      console.log("[webhook] No alert configured for", { shop, inventoryItemId });
      return new Response();
    }

    let totalAvailable = available;
    try {
      let accessToken = session?.accessToken;
      if (!accessToken) {
        const latestSessionForToken = await prisma.session.findFirst({
          where: { shop },
          orderBy: { expires: "desc" },
        });
        accessToken = latestSessionForToken?.accessToken;
      }

      if (accessToken) {
        const gid = `gid://shopify/InventoryItem/${inventoryItemId}`;
        const resp = await fetch(`https://${shop}/admin/api/${apiVersion}/graphql.json`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": accessToken,
          },
          body: JSON.stringify({
            query: `#graphql\n              query TotalAvailable($id: ID!) {\n                inventoryItem(id: $id) {\n                  inventoryLevels(first: 250) {\n                    edges { node { available } }\n                  }\n                }\n              }\n            `,
            variables: { id: gid },
          }),
        });
        const data = await resp.json();
        const levels = data?.data?.inventoryItem?.inventoryLevels?.edges || [];
        totalAvailable = levels.reduce((sum, e) => sum + Number(e?.node?.available ?? 0), 0);
        console.log("[webhook] totalAvailable across locations", { inventoryItemId, totalAvailable });
      }
    } catch (err) {
      console.log("[webhook] Failed to compute totalAvailable, using location available", err);
    }

    if (totalAvailable <= alert.threshold) {
      const latestSession = await prisma.session.findFirst({
        where: { shop },
        orderBy: { expires: "desc" },
      });
      const to = process.env.ALERT_EMAIL_TO || latestSession?.email || process.env.SMTP_USER;

      if (to) {
        console.log("[webhook] Sending low stock email", { to, available: totalAvailable, threshold: alert.threshold, product: alert.productTitle, variant: alert.variantTitle });
        await sendLowStockEmail({
          to,
          productTitle: alert.productTitle,
          variantTitle: alert.variantTitle,
          available: totalAvailable,
          threshold: alert.threshold,
        });
      } else {
        console.log("[webhook] No recipient email available");
      }
    } else {
      console.log("[webhook] Stock above threshold", { available: totalAvailable, threshold: alert.threshold });
    }

    return new Response();
  } catch (error) {
    console.error(`Error handling ${topic} for ${shop}`, error);
    return new Response();
  }
};


