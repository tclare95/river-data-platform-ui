"use client";

import dynamic from "next/dynamic";
import { lazyPart } from "@/components/lazy-part";
import { LoadingState } from "@/components/states";

// As tall as a chart with its caption, so that nothing moves when the chart arrives.
const reserved = "min-h-70 sm:min-h-86";
const loading = () => <LoadingState label="Loading chart" className={reserved} />;
const failed = "Chart didn’t load";

// Chart code is large. Loaded apart, it delays only the plot, not the readings around it.
export const HistoryChart = lazyPart(
  () => dynamic(async () => (await import("./history-chart")).HistoryChart, { loading }),
  failed,
  reserved,
);
export const RainfallChart = lazyPart(
  () => dynamic(async () => (await import("./rainfall-chart")).RainfallChart, { loading }),
  failed,
  reserved,
);
