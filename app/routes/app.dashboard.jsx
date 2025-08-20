import { useEffect, useMemo, useState } from "react";
import { json } from "@remix-run/node";
import { Form, useLoaderData, useNavigation, useSubmit } from "@remix-run/react";
import {
  Page,
  Card,
  DataTable,
  Button,
  Banner,
  BlockStack,
  Text,
  InlineStack,
  Badge,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ScatterChart, Scatter, Cell } from "recharts";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";


export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);

  // Fetch products, variants, inventory levels
  const query = `#graphql
    query dashboardProducts($cursor: String) {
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

  // Calculate low stock data and inventory performance
  const lowStockData = items
    .map((item) => {
      const threshold = thresholdsByInventoryItemId[item.inventoryItemId] || 0;
      const isLowStock = item.available <= threshold;
      const reorderQuantity = Math.max(threshold - item.available, 0);
      
      // Calculate inventory performance metrics
      const stockRatio = threshold > 0 ? (item.available / threshold) * 100 : 100;
      const inventoryTurnover = threshold > 0 ? (threshold - item.available) / threshold : 0;
      const isDeadStock = item.available > threshold * 2; // Overstocked by 2x threshold
      const isFastSeller = item.available < threshold * 0.3; // Below 30% of threshold
      
      return {
        ...item,
        threshold,
        isLowStock,
        reorderQuantity,
        stockRatio,
        inventoryTurnover,
        isDeadStock,
        isFastSeller,
      };
    })
    .filter((item) => item.threshold > 0); // Only show items with thresholds set

  // Top 5 products with lowest inventory compared to threshold
  const topLowStock = lowStockData
    .filter((item) => item.isLowStock)
    .sort((a, b) => a.stockRatio - b.stockRatio)
    .slice(0, 5);

  // Chart data - products most frequently below threshold
  const chartData = lowStockData
    .filter((item) => item.isLowStock)
    .reduce((acc, item) => {
      const key = item.productTitle;
      if (!acc[key]) {
        acc[key] = { name: key, count: 0, totalReorder: 0 };
      }
      acc[key].count += 1;
      acc[key].totalReorder += item.reorderQuantity;
      return acc;
    }, {});

  const chartDataArray = Object.values(chartData)
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  // Prepare heatmap data for inventory performance
  const heatmapData = lowStockData.map(item => ({
    name: `${item.productTitle} - ${item.variantTitle || 'Default'}`,
    available: item.available,
    threshold: item.threshold,
    turnover: item.inventoryTurnover,
    stockRatio: item.stockRatio,
    isDeadStock: item.isDeadStock,
    isFastSeller: item.isFastSeller,
  }));

  // Dead stock items (overstocked)
  const deadStockItems = lowStockData.filter(item => item.isDeadStock);
  
  // Fast sellers (low inventory)
  const fastSellers = lowStockData.filter(item => item.isFastSeller);

  return json({ 
    lowStockData, 
    topLowStock, 
    chartData: chartDataArray,
    heatmapData,
    deadStockItems,
    fastSellers,
    totalLowStockItems: lowStockData.filter(item => item.isLowStock).length,
    totalDeadStockItems: deadStockItems.length,
    totalFastSellers: fastSellers.length,
  });
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const action = formData.get("action");

  // Import email utilities only in server action
  const { getEmailTransporter } = await import("../email.server");

  if (action === "generate-po") {
    // Fetch current data for PO generation
    const { admin } = await authenticate.admin(request);
    
    const query = `#graphql
      query poProducts($cursor: String) {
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

    // Load thresholds and filter low stock items
    const alerts = await prisma.alert.findMany({ where: { shop: session.shop } });
    const thresholdsByInventoryItemId = Object.fromEntries(
      alerts.map((a) => [a.inventoryItemId, a.threshold])
    );

    const lowStockItems = items
      .map((item) => {
        const threshold = thresholdsByInventoryItemId[item.inventoryItemId] || 0;
        const isLowStock = item.available <= threshold;
        const reorderQuantity = Math.max(threshold - item.available, 0);
        return {
          ...item,
          threshold,
          isLowStock,
          reorderQuantity,
        };
      })
      .filter((item) => item.isLowStock && item.threshold > 0);

    // Generate CSV
    const csvHeaders = ["Product", "Variant", "Available", "Threshold", "Reorder Quantity"];
    const csvRows = lowStockItems.map(item => [
      item.productTitle,
      item.variantTitle || "Default",
      item.available,
      item.threshold,
      item.reorderQuantity
    ]);

    const csvContent = [csvHeaders, ...csvRows]
      .map(row => row.map(cell => `"${cell}"`).join(","))
      .join("\n");

    const filename = `purchase-order-${session.shop}-${new Date().toISOString().split('T')[0]}.csv`;

    // Email the CSV to the alert email address
    const to = process.env.ALERT_EMAIL_TO || process.env.SMTP_USER;
    if (to) {
      try {
        const transporter = getEmailTransporter();
        await transporter.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER,
          to,
          subject: `📋 Purchase Order - ${session.shop}`,
          text: `Purchase order generated for ${lowStockItems.length} low stock items.\n\nTotal reorder quantity: ${lowStockItems.reduce((sum, item) => sum + item.reorderQuantity, 0)} units.`,
          attachments: [
            {
              filename,
              content: csvContent,
              contentType: 'text/csv',
            },
          ],
        });
        console.log(`[dashboard] Purchase order emailed to ${to}`);
      } catch (error) {
        console.error("[dashboard] Failed to email purchase order", error);
      }
    }

    return new Response(csvContent, {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  return json({ ok: true });
};

export default function DashboardPage() {
  const { 
    lowStockData, 
    topLowStock, 
    chartData, 
    heatmapData,
    deadStockItems,
    fastSellers,
    totalLowStockItems,
    totalDeadStockItems,
    totalFastSellers,
  } = useLoaderData();
  const submit = useSubmit();
  const navigation = useNavigation();
  const isGeneratingPO = navigation.state === "submitting";

  const onGeneratePO = () => {
    const form = new FormData();
    form.append("action", "generate-po");
    submit(form, { method: "post" });
  };

  const handleAddDiscount = (item) => {
    // Open Shopify Admin discounts page
    window.open('https://admin.shopify.com/store/abdu-store1/discounts', '_blank');
  };

  const handleBundleProduct = (item) => {
    // Open Shopify Admin product page for bundling
    const productId = item.productId.replace("gid://shopify/Product/", "");
    // Use the shop domain from the current session
    const shopDomain = window.location.hostname.split('.')[0] + '.myshopify.com';
    window.open(`https://${shopDomain}/admin/products/${productId}`, '_blank');
  };

  const polarisRows = topLowStock.map((item) => [
    `${item.productTitle} / ${item.variantTitle || "Default"}`,
    String(item.available),
    String(item.threshold),
    String(item.reorderQuantity),
    <Badge tone={item.stockRatio < 25 ? "critical" : "warning"}>
      {Math.round(item.stockRatio)}% of threshold
    </Badge>,
  ]);

  return (
    <Page>
      <TitleBar title="Low Stock Dashboard" />
      <BlockStack gap="400">
        <Banner tone="info">
          Monitor your inventory levels and generate purchase orders for low stock items.
        </Banner>

        <InlineStack gap="400">
          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">
                Low Stock Overview
              </Text>
              <Text as="p" variant="bodyMd">
                {totalLowStockItems} items below threshold
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">
                Inventory Performance
              </Text>
              <Text as="p" variant="bodyMd">
                {totalFastSellers} fast sellers • {totalDeadStockItems} dead stock
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="200">
              <Text as="h2" variant="headingMd">
                Quick Actions
              </Text>
              <Button 
                primary 
                loading={isGeneratingPO} 
                onClick={onGeneratePO}
              >
                Generate Purchase Order
              </Button>
            </BlockStack>
          </Card>
        </InlineStack>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">
              Top 5 Low Stock Products
            </Text>
            <DataTable
              columnContentTypes={["text", "numeric", "numeric", "numeric", "text"]}
              headings={["Product / Variant", "Available", "Threshold", "Reorder Qty", "Status"]}
              rows={polarisRows}
            />
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">
              Low Stock Frequency by Product
            </Text>
            <div style={{ width: "100%", height: "300px" }}>
              <ResponsiveContainer>
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis 
                    dataKey="name" 
                    angle={-45}
                    textAnchor="end"
                    height={80}
                    interval={0}
                  />
                  <YAxis />
                  <Tooltip />
                  <Bar dataKey="count" fill="#8884d8" name="Low Stock Variants" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">
              Inventory Heatmap - Fast Sellers vs Dead Stock
            </Text>
            <div style={{ width: "100%", height: "420px" }}>
              <ResponsiveContainer>
                <ScatterChart margin={{ top: 10, right: 16, bottom: 50, left: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis 
                    type="number" 
                    dataKey="available" 
                    name="Available Stock"
                    tickMargin={8}
                    label={{ value: "Available Stock", position: "bottom", offset: 0 }}
                  />
                  <YAxis 
                    type="number" 
                    dataKey="threshold" 
                    name="Threshold"
                    tickMargin={8}
                    label={{ value: "Threshold", angle: -90, position: "insideLeft" }}
                  />
                  <Tooltip 
                    formatter={(value, name) => [value, name === 'available' ? 'Available' : 'Threshold']}
                    labelFormatter={(label) => `Stock Level`}
                  />
                  <Scatter data={heatmapData} fill="#8884d8">
                    {heatmapData.map((entry, index) => (
                      <Cell 
                        key={`cell-${index}`}
                        fill={entry.isDeadStock ? "#ff4444" : entry.isFastSeller ? "#44ff44" : "#8884d8"}
                      />
                    ))}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </div>
            <InlineStack gap="200">
              <InlineStack gap="100">
                <div style={{ width: 12, height: 12, backgroundColor: "#44ff44", borderRadius: 2 }}></div>
                <Text variant="bodySm">Fast Sellers</Text>
              </InlineStack>
              <InlineStack gap="100">
                <div style={{ width: 12, height: 12, backgroundColor: "#8884d8", borderRadius: 2 }}></div>
                <Text variant="bodySm">Normal Stock</Text>
              </InlineStack>
              <InlineStack gap="100">
                <div style={{ width: 12, height: 12, backgroundColor: "#ff4444", borderRadius: 2 }}></div>
                <Text variant="bodySm">Dead Stock</Text>
              </InlineStack>
            </InlineStack>
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between">
              <Text as="h2" variant="headingMd">
                🚨 Dead Stock - Consider Discounting or Bundling
              </Text>
              <Badge tone="critical" size="large">
                {deadStockItems.length} items overstocked
              </Badge>
            </InlineStack>
            
            {deadStockItems.length > 0 ? (
              <div style={{ marginTop: "16px" }}>
                <DataTable
                  columnContentTypes={["text", "text", "text", "text", "text"]}
                  headings={["Product / Variant", "Available", "Threshold", "Overstock %", "Actions"]}
                  rows={deadStockItems.slice(0, 10).map((item) => {
                    const overstockPercent = Math.round(((item.available - item.threshold) / item.threshold) * 100);
                    return [
                      <div style={{ padding: "8px 0", textAlign: "left" }}>
                        <Text variant="bodyMd" fontWeight="bold">{item.productTitle}</Text>
                        <Text variant="bodySm" tone="subdued">{item.variantTitle || "Default"}</Text>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <Badge tone="critical" size="large">{item.available}</Badge>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <Text variant="bodyMd">{item.threshold}</Text>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <Badge tone="warning" size="large">+{overstockPercent}%</Badge>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <InlineStack gap="200">
                          <Button 
                            size="small" 
                            variant="primary"
                            onClick={() => handleAddDiscount(item)}
                          >
                            Add Discount
                          </Button>
                          <Button 
                            size="small" 
                            variant="plain"
                            onClick={() => handleBundleProduct(item)}
                          >
                            Bundle
                          </Button>
                        </InlineStack>
                      </div>,
                    ];
                  })}
                />
              </div>
            ) : (
              <Banner tone="success">
                <Text variant="bodyMd">Great! No dead stock items found. Your inventory is well-managed.</Text>
              </Banner>
            )}
            
            {deadStockItems.length > 10 && (
              <Text variant="bodySm" as="p" tone="subdued">
                Showing top 10 of {deadStockItems.length} dead stock items
              </Text>
            )}
          </BlockStack>
        </Card>

        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between">
              <Text as="h2" variant="headingMd">
                ⚡ Fast Sellers - High Demand Items
              </Text>
              <Badge tone="success" size="large">
                {fastSellers.length} items
              </Badge>
            </InlineStack>
            
            {fastSellers.length > 0 ? (
              <div style={{ marginTop: "16px" }}>
                <DataTable
                  columnContentTypes={["text", "text", "text", "text", "text"]}
                  headings={["Product / Variant", "Available", "Threshold", "Stock %", "Status"]}
                  rows={fastSellers.slice(0, 10).map((item) => {
                    const stockPercent = Math.round((item.available / item.threshold) * 100);
                    return [
                      <div style={{ padding: "8px 0", textAlign: "left" }}>
                        <Text variant="bodyMd" fontWeight="bold">{item.productTitle}</Text>
                        <Text variant="bodySm" tone="subdued">{item.variantTitle || "Default"}</Text>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <Badge tone="critical" size="large">{item.available}</Badge>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <Text variant="bodyMd">{item.threshold}</Text>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <Badge tone="warning" size="large">{stockPercent}%</Badge>
                      </div>,
                      <div style={{ padding: "8px 0", textAlign: "center" }}>
                        <Badge tone="success" size="large">High Demand</Badge>
                      </div>,
                    ];
                  })}
                />
              </div>
            ) : (
              <Banner tone="info">
                <Text variant="bodyMd">No fast sellers detected. Consider lowering thresholds to identify high-demand items.</Text>
              </Banner>
            )}
            
            {fastSellers.length > 10 && (
              <Text variant="bodySm" as="p" tone="subdued">
                Showing top 10 of {fastSellers.length} fast sellers
              </Text>
            )}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}