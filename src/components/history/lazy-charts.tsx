"use client";

import dynamic from "next/dynamic";

// Chart code is large. Loaded apart, it delays only the history below, not the latest reading.
export const HistoryChart = dynamic(async () => (await import("./history-chart")).HistoryChart);
export const RainfallHistory = dynamic(
  async () => (await import("./rainfall-history")).RainfallHistory,
);
