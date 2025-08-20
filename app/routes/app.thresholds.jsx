import { useEffect, useMemo, useState } from "react";
import { json } from "@remix-run/node";
import { Form, useLoaderData, useNavigation, useSubmit } from "@remix-run/react";
import {
  Page,
  Card,
  DataTable,
  TextField,
  Button,
  Banner,
  BlockStack,
  Text,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";

export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);

  // Fetch products, variants, inventory item IDs and available quantities
  const query = `#graphql
    query thresholdsProducts($cursor: String) {
      products(first: 50, after: $cursor) {
        edges {
          cursor
          node {
            id
            title
            variants(first: 100) {
              edges {
                node {
                  id
                  title
                  inventoryItem {
                    id
                  }
                  inventoryQuantity
                }
              }
            }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;

  let cursor = null;
  const items = [];
  do {
    const resp = await admin.graphql(query, { variables: { cursor } });
    const data = await resp.json();
    const page = data.data.products;
    for (const edge of page.edges) {
      const product = edge.node;
      for (const vEdge of product.variants.edges) {
        const variant = vEdge.node;
        const inventoryItemId = variant.inventoryItem?.id?.replace("gid://shopify/InventoryItem/", "");
        items.push({
          productId: product.id,
          productTitle: product.title,
          variantId: variant.id,
          variantTitle: variant.title,
          inventoryItemId,
          available: variant.inventoryQuantity ?? 0,
        });
      }
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);

  // Load thresholds
  const alerts = await prisma.alert.findMany({ where: { shop: session.shop } });
  const thresholdsByInventoryItemId = Object.fromEntries(
    alerts.map((a) => [a.inventoryItemId, a.threshold])
  );

  return json({ items, thresholdsByInventoryItemId });
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const payload = JSON.parse(formData.get("payload") || "{}");

  // Upsert thresholds
  const writes = payload.items?.map((row) =>
    prisma.alert.upsert({
      where: { shop_inventoryItemId: { shop: session.shop, inventoryItemId: String(row.inventoryItemId) } },
      create: {
        shop: session.shop,
        inventoryItemId: String(row.inventoryItemId),
        variantId: String(row.variantId),
        productTitle: String(row.productTitle),
        variantTitle: String(row.variantTitle ?? "Default"),
        threshold: Number(row.threshold ?? 0),
      },
      update: {
        threshold: Number(row.threshold ?? 0),
        productTitle: String(row.productTitle),
        variantTitle: String(row.variantTitle ?? "Default"),
        variantId: String(row.variantId),
      },
    })
  ) || [];

  await prisma.$transaction(writes);

  return json({ ok: true });
};

export default function ThresholdsPage() {
  const { items, thresholdsByInventoryItemId } = useLoaderData();
  const submit = useSubmit();
  const navigation = useNavigation();
  const [rows, setRows] = useState(() => items.map((it) => ({ ...it, threshold: thresholdsByInventoryItemId[it.inventoryItemId] ?? 0 })));

  const isSubmitting = navigation.state === "submitting";

  const polarisRows = useMemo(() => {
    return rows.map((r, idx) => {
      const status = Number(r.available) <= Number(r.threshold) ? "⚠️ Low" : "✅ OK";
      return [
        `${r.productTitle} / ${r.variantTitle}`,
        String(r.available ?? 0),
        <TextField
          key={`tf-${r.inventoryItemId}`}
          type="number"
          value={String(r.threshold ?? 0)}
          onChange={(val) => {
            const next = [...rows];
            next[idx] = { ...r, threshold: Number(val || 0) };
            setRows(next);
          }}
          autoComplete="off"
        />,
        status,
      ];
    });
  }, [rows]);

  const onSave = () => {
    const payload = { items: rows.map(({ productTitle, variantTitle, variantId, inventoryItemId, threshold }) => ({
      productTitle, variantTitle, variantId, inventoryItemId, threshold,
    })) };
    const form = new FormData();
    form.append("payload", JSON.stringify(payload));
    submit(form, { method: "post" });
  };

  return (
    <Page>
      <TitleBar title="Low stock thresholds" />
      <BlockStack gap="400">
        <Banner tone="info">
          Set a custom low stock threshold for each variant. When available inventory goes below the threshold, we’ll email you.
        </Banner>
        <Card>
          <DataTable
            columnContentTypes={["text", "numeric", "text", "text"]}
            headings={["Product / Variant", "Available", "Threshold", "Status"]}
            rows={polarisRows}
            stickyHeader
          />
        </Card>
        <Button primary loading={isSubmitting} onClick={onSave}>Save</Button>
        <Text variant="bodySm" as="p">Rows: {rows.length}</Text>
      </BlockStack>
    </Page>
  );
}


